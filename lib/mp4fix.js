// 录好的 MP4 补上总时长。
// MediaRecorder 边录边出的是「分段 MP4」，文件开头的时长写的是 0：有的播放器显示不了总时长、拖不了进度条。
// 录完后把每一段的实际长度加起来，原地改写开头 mvhd / tkhd / mdhd 里的时长字段（大小不变，不用重写整个文件）。
const fs = require('fs');

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'mvex', 'moof', 'traf']);

function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return n === len ? b : b.subarray(0, n);
}
// 列出 buf 里 [start, end) 之间的盒子；base 是 buf 在文件里的位置
function children(buf, start, end, base = 0) {
  const out = [];
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let hdr = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(off + 8)); hdr = 16; }
    if (size === 0) size = end - off;
    if (size < hdr || off + size > end) break;
    out.push({ type, off, size, hdr, pos: base + off });
    off += size;
  }
  return out;
}
const find = (buf, box, type) => children(buf, box.off + box.hdr, box.off + box.size).filter((b) => b.type === type);

// 每条轨道实际有多长（按轨道自己的时间单位）
function trackEnds(fd, fileSize, moovBuf, moovBox) {
  const trex = {};
  for (const mvex of find(moovBuf, moovBox, 'mvex')) {
    for (const t of find(moovBuf, mvex, 'trex')) {
      const p = t.off + t.hdr;
      trex[moovBuf.readUInt32BE(p + 4)] = moovBuf.readUInt32BE(p + 12); // default_sample_duration
    }
  }
  const ends = {};
  let pos = 0;
  while (pos + 8 <= fileSize) {
    const h = readAt(fd, pos, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    if (size === 1 && h.length >= 16) size = Number(h.readBigUInt64BE(8));
    if (size === 0) size = fileSize - pos;
    if (size < 8) break;
    if (type === 'moof' && size < 64 * 1024 * 1024) {
      const m = readAt(fd, pos, size);
      const moof = children(m, 0, m.length)[0];
      for (const traf of find(m, moof, 'traf')) {
        let id = 0, def = 0, base = 0, sum = 0;
        for (const b of children(m, traf.off + traf.hdr, traf.off + traf.size)) {
          const p = b.off + b.hdr;
          const ver = m[p];
          const flags = m.readUIntBE(p + 1, 3);
          if (b.type === 'tfhd') {
            id = m.readUInt32BE(p + 4);
            let q = p + 8;
            if (flags & 0x1) q += 8;
            if (flags & 0x2) q += 4;
            def = flags & 0x8 ? m.readUInt32BE(q) : trex[id] || 0;
          } else if (b.type === 'tfdt') {
            base = ver ? Number(m.readBigUInt64BE(p + 4)) : m.readUInt32BE(p + 4);
          } else if (b.type === 'trun') {
            const count = m.readUInt32BE(p + 4);
            let q = p + 8;
            if (flags & 0x1) q += 4;
            if (flags & 0x4) q += 4;
            const per = ((flags & 0x100) ? 4 : 0) + ((flags & 0x200) ? 4 : 0) + ((flags & 0x400) ? 4 : 0) + ((flags & 0x800) ? 4 : 0);
            for (let i = 0; i < count; i++) {
              sum += flags & 0x100 ? m.readUInt32BE(q) : def;
              q += per;
            }
          }
        }
        if (id) ends[id] = Math.max(ends[id] || 0, base + sum);
      }
    }
    pos += size;
  }
  return ends;
}

// 返回补好的时长（毫秒）；不是分段 MP4、或者看不懂就什么都不改，返回 0
function fixMp4Duration(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    const fileSize = fs.fstatSync(fd).size;
    // 开头的 ftyp + moov 一般几 KB
    const head = readAt(fd, 0, Math.min(fileSize, 256 * 1024));
    const moov = children(head, 0, head.length).find((b) => b.type === 'moov');
    if (!moov) return 0;
    const mvhd = find(head, moov, 'mvhd')[0];
    if (!mvhd) return 0;
    const mv = mvhd.off + mvhd.hdr;
    const mvVer = head[mv];
    const movieScale = head.readUInt32BE(mv + (mvVer ? 20 : 12));
    const ends = trackEnds(fd, fileSize, head, moov);
    let maxSec = 0;
    const writes = [];
    const put = (off, ver, value) => {
      const b = Buffer.alloc(ver ? 8 : 4);
      if (ver) b.writeBigUInt64BE(BigInt(Math.round(value)));
      else b.writeUInt32BE(Math.min(0xffffffff, Math.round(value)));
      writes.push([b, off]);
    };
    for (const trak of find(head, moov, 'trak')) {
      const tkhd = find(head, trak, 'tkhd')[0];
      const mdia = find(head, trak, 'mdia')[0];
      const mdhd = mdia && find(head, mdia, 'mdhd')[0];
      if (!tkhd || !mdhd) continue;
      const tk = tkhd.off + tkhd.hdr;
      const tkVer = head[tk];
      const id = head.readUInt32BE(tk + (tkVer ? 20 : 12));
      const md = mdhd.off + mdhd.hdr;
      const mdVer = head[md];
      const scale = head.readUInt32BE(md + (mdVer ? 20 : 12));
      const end = ends[id] || 0;
      if (!scale || !end) continue;
      const sec = end / scale;
      maxSec = Math.max(maxSec, sec);
      put(md + (mdVer ? 24 : 16), mdVer, end);
      put(tk + (tkVer ? 28 : 20), tkVer, sec * movieScale);
    }
    if (!maxSec || !movieScale) return 0;
    put(mv + (mvVer ? 24 : 16), mvVer, maxSec * movieScale);
    for (const [b, off] of writes) fs.writeSync(fd, b, 0, b.length, off);
    return Math.round(maxSec * 1000);
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { fixMp4Duration };
