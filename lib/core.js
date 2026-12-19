// 录屏里不依赖 Electron 的部分（选录制格式在 ui/mime.mjs）：起文件名、改名、历史记录、边录边写文件。
const fs = require('fs');
const path = require('path');

// ---------------- 文件名 ----------------
const pad = (n) => String(n).padStart(2, '0');
function baseName(kind, d = new Date()) {
  return `${kind === 'audio' ? '录音' : '录屏'} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
}
// 同名就在后面加 (2)、(3)…，不覆盖已有文件
function uniquePath(dir, base, ext, exists = fs.existsSync) {
  let p = path.join(dir, `${base}.${ext}`);
  for (let i = 2; exists(p); i++) p = path.join(dir, `${base} (${i}).${ext}`);
  return p;
}
// 用户输入的新名字：去掉路径符号和 Windows 不允许的字符，扩展名保持原样
function cleanName(name) {
  let s = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[. ]+/, '').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  return s.slice(0, 120);
}
function renameTarget(oldPath, newName, exists = fs.existsSync) {
  const ext = path.extname(oldPath);
  let base = cleanName(newName);
  if (base.toLowerCase().endsWith(ext.toLowerCase())) base = base.slice(0, -ext.length).trim();
  if (!base) return null;
  const dir = path.dirname(oldPath);
  const want = path.join(dir, base + ext);
  if (want === oldPath) return oldPath;
  return uniquePath(dir, base, ext.slice(1), (p) => p !== oldPath && exists(p));
}

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

// ---------------- 历史记录（只存在本机 JSON 里） ----------------
function createHistory(file, { max = 200 } = {}) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(list)) list = []; } catch { list = []; }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(list, null, 1)); };
  let seq = Date.now();
  return {
    add(item) {
      const it = { id: String(++seq), ...item };
      list.unshift(it);
      list = list.slice(0, max);
      save();
      return it;
    },
    get: (id) => list.find((x) => x.id === id) || null,
    update(id, patch) {
      const it = list.find((x) => x.id === id);
      if (!it) return null;
      Object.assign(it, patch);
      save();
      return it;
    },
    remove(id) { const n = list.length; list = list.filter((x) => x.id !== id); if (list.length !== n) save(); },
    // 列出时顺便核对文件还在不在、现在多大；被用户在外面删掉的就不再显示
    list(stat = (p) => fs.statSync(p)) {
      const out = [];
      let changed = false;
      for (const it of list) {
        try { const st = stat(it.path); if (st.size !== it.size) { it.size = st.size; changed = true; } out.push({ ...it }); } catch { changed = true; }
      }
      if (changed) { list = list.filter((it) => out.some((o) => o.id === it.id)); save(); }
      return out;
    },
  };
}

// ---------------- 边录边写 ----------------
// 界面每秒交来一块数据，按顺序追加到文件里；不在内存里攒整段视频
function createWriter() {
  const open = new Map(); // id → { fd, path, size, chain }
  let n = 0;
  return {
    open(dir, base, ext) {
      fs.mkdirSync(dir, { recursive: true });
      const p = uniquePath(dir, base, ext);
      const fd = fs.openSync(p, 'wx');
      const id = String(++n);
      open.set(id, { fd, path: p, size: 0, chain: Promise.resolve() });
      return { id, path: p };
    },
    append(id, buf) {
      const f = open.get(id);
      if (!f) return Promise.reject(new Error('文件已经关了'));
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf);
      f.chain = f.chain.then(() => new Promise((res, rej) => fs.write(f.fd, b, 0, b.length, null, (err) => (err ? rej(err) : ((f.size += b.length), res(f.size))))));
      return f.chain;
    },
    async close(id) {
      const f = open.get(id);
      if (!f) return null;
      open.delete(id);
      try { await f.chain; } catch {}
      fs.closeSync(f.fd);
      return { path: f.path, size: fs.statSync(f.path).size };
    },
    // 录失败、什么都没录到：删掉空文件
    async abort(id) {
      const f = open.get(id);
      if (!f) return;
      open.delete(id);
      try { await f.chain; } catch {}
      try { fs.closeSync(f.fd); } catch {}
      try { if (fs.statSync(f.path).size === 0) fs.unlinkSync(f.path); } catch {}
    },
    get openCount() { return open.size; },
  };
}

module.exports = { baseName, uniquePath, cleanName, renameTarget, fmtDur, createHistory, createWriter };
