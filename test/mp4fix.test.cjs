const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixMp4Duration } = require('../lib/mp4fix');

// 拼一个最小的「分段 MP4」：开头时长是 0，后面几段 moof + mdat
const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
const full = (ver, flags) => u32(((ver & 0xff) << 24) | flags);
const mvhd = (scale) => box('mvhd', full(0, 0), u32(0, 0, scale, 0), Buffer.alloc(80));
const tkhd = (id) => box('tkhd', full(0, 3), u32(0, 0, id, 0, 0), Buffer.alloc(60));
const mdhd = (scale) => box('mdhd', full(0, 0), u32(0, 0, scale, 0), Buffer.alloc(4));
const trak = (id, scale) => box('trak', tkhd(id), box('mdia', mdhd(scale)));
const trex = (id, def) => box('trex', full(0, 0), u32(id, 1, def, 0, 0));
const traf = (id, base, durs, defDur) => box('traf',
  defDur ? box('tfhd', full(0, 0x8), u32(id, defDur)) : box('tfhd', full(0, 0), u32(id)),
  box('tfdt', full(1, 0), Buffer.from([0, 0, 0, 0]), u32(base)),
  durs ? box('trun', full(0, 0x301), u32(durs.length, 0), ...durs.map((d) => u32(d, 10))) : box('trun', full(0, 0x200), u32(4), u32(10, 10, 10, 10)));

function sample() {
  // 轨道 1：声音 48000/秒；轨道 2：画面 30000/秒，每帧 1000
  const moov = box('moov', mvhd(1000), trak(1, 48000), trak(2, 30000), box('mvex', trex(1, 1024), trex(2, 1000)));
  const frags = [];
  for (let i = 0; i < 3; i++) {
    frags.push(box('moof', traf(1, i * 96000, Array(94).fill(1024)), traf(2, i * 60000, null, 0)), box('mdat', Buffer.alloc(100)));
  }
  // 最后一段画面用 tfhd 里的默认帧长
  frags.push(box('moof', traf(2, 180000, null, 1000)), box('mdat', Buffer.alloc(10)));
  return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), moov, ...frags]);
}

test('分段 MP4 补上总时长（原地改，文件大小不变）', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rec-mp4-')), 'a.mp4');
  const buf = sample();
  fs.writeFileSync(f, buf);
  // 声音：2*96000 + 94*1024 = 288256 / 48000 = 6.005 秒；画面：180000 + 4*1000 = 184000 / 30000 = 6.133 秒
  const ms = fixMp4Duration(f);
  assert.strictEqual(ms, 6133);
  const out = fs.readFileSync(f);
  assert.strictEqual(out.length, buf.length);
  const mv = out.indexOf('mvhd') + 4;
  assert.strictEqual(out.readUInt32BE(mv + 16), 6133);
  const mdhds = [];
  for (let p = out.indexOf('mdhd'); p > 0; p = out.indexOf('mdhd', p + 1)) mdhds.push(out.readUInt32BE(p + 4 + 16));
  assert.deepStrictEqual(mdhds, [288256, 184000]);
  // 只改了时长字段
  let diff = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] !== out[i]) diff++;
  assert.ok(diff <= 5 * 4, '改动的字节数：' + diff);
});

test('不是 MP4 / 没有分段就不动', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-mp4-'));
  const a = path.join(dir, 'x.webm');
  fs.writeFileSync(a, Buffer.from('1a45dfa3000000', 'hex'));
  assert.strictEqual(fixMp4Duration(a), 0);
  const b = path.join(dir, 'y.mp4');
  const only = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0')), box('moov', mvhd(1000), trak(1, 48000))]);
  fs.writeFileSync(b, only);
  assert.strictEqual(fixMp4Duration(b), 0);
  assert.ok(fs.readFileSync(b).equals(only));
});
