const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { baseName, uniquePath, cleanName, renameTarget, fmtDur, createHistory, createWriter } = require('../lib/core');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rec-test-'));

test('优先 MP4，不支持就用 WebM', async () => {
  const { pickMime, extFor } = await import('../ui/mime.mjs');
  const only = (...ok) => (t) => ok.includes(t);
  assert.strictEqual(pickMime(only('video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm')), 'video/mp4;codecs=avc1.42E01E,mp4a.40.2');
  assert.strictEqual(pickMime(only('video/webm;codecs=vp8,opus', 'video/webm')), 'video/webm;codecs=vp8,opus');
  assert.strictEqual(pickMime(only('video/mp4;codecs=avc1'), { audio: false }), 'video/mp4;codecs=avc1');
  assert.strictEqual(pickMime(only('audio/mp4', 'audio/webm;codecs=opus'), { video: false }), 'audio/mp4');
  assert.strictEqual(pickMime(only('audio/webm;codecs=opus'), { video: false }), 'audio/webm;codecs=opus');
  assert.strictEqual(pickMime(() => { throw new Error('x'); }), '');
  assert.strictEqual(extFor('video/mp4;codecs=avc1', true), 'mp4');
  assert.strictEqual(extFor('audio/mp4', false), 'm4a');
  assert.strictEqual(extFor('video/webm;codecs=vp9', true), 'webm');
  assert.strictEqual(extFor('audio/webm;codecs=opus', false), 'weba');
  assert.strictEqual(extFor('', true), 'webm');
});

test('文件名：按时间起名，重名加编号', () => {
  const d = new Date(2026, 11, 9, 8, 5, 3);
  assert.strictEqual(baseName('screen', d), '录屏 2026-12-09 08.05.03');
  assert.strictEqual(baseName('audio', d), '录音 2026-12-09 08.05.03');
  const have = new Set(['/x/a.mp4', '/x/a (2).mp4']);
  assert.strictEqual(uniquePath('/x', 'a', 'mp4', (p) => have.has(p)), path.join('/x', 'a (3).mp4'));
  assert.strictEqual(uniquePath('/x', 'b', 'mp4', () => false), path.join('/x', 'b.mp4'));
});

test('改名：去掉不能用的字符、保留扩展名、不覆盖别的文件', () => {
  assert.strictEqual(cleanName(' 周会/记录:第1次?  '), '周会 记录 第1次');
  assert.strictEqual(cleanName('...隐藏'), '隐藏');
  assert.strictEqual(cleanName('结尾点. '), '结尾点');
  assert.strictEqual(cleanName('CON'), '_CON');
  const dir = tmp();
  const a = path.join(dir, '录屏 1.mp4');
  fs.writeFileSync(a, 'x');
  fs.writeFileSync(path.join(dir, '周会.mp4'), 'y');
  assert.strictEqual(renameTarget(a, '周会'), path.join(dir, '周会 (2).mp4'));
  assert.strictEqual(renameTarget(a, '新名字.mp4'), path.join(dir, '新名字.mp4'));
  assert.strictEqual(renameTarget(a, '录屏 1'), a);
  assert.strictEqual(renameTarget(a, ' / '), null);
  assert.strictEqual(renameTarget(a, '../../逃出去'), path.join(dir, '逃出去.mp4'));
});

test('时长显示', () => {
  assert.strictEqual(fmtDur(0), '00:00');
  assert.strictEqual(fmtDur(65_400), '01:05');
  assert.strictEqual(fmtDur(3_725_000), '1:02:05');
});

test('历史：加、改、删，文件被外面删掉就不再显示', () => {
  const dir = tmp();
  const f1 = path.join(dir, 'a.mp4');
  const f2 = path.join(dir, 'b.m4a');
  fs.writeFileSync(f1, 'abc');
  fs.writeFileSync(f2, 'abcdef');
  const hf = path.join(dir, 'data', 'history.json');
  const h = createHistory(hf);
  const a = h.add({ path: f1, name: 'a.mp4', size: 3, kind: 'screen', duration: 5000, at: 1 });
  const b = h.add({ path: f2, name: 'b.m4a', size: 1, kind: 'audio', duration: 3000, at: 2 });
  assert.notStrictEqual(a.id, b.id);
  let l = h.list();
  assert.deepStrictEqual(l.map((x) => x.name), ['b.m4a', 'a.mp4']);
  assert.strictEqual(l[0].size, 6, '大小按磁盘上的算');
  h.update(a.id, { name: 'c.mp4' });
  assert.strictEqual(createHistory(hf).get(a.id).name, 'c.mp4', '存到硬盘里了');
  fs.unlinkSync(f2);
  l = h.list();
  assert.deepStrictEqual(l.map((x) => x.id), [a.id]);
  h.remove(a.id);
  assert.deepStrictEqual(createHistory(hf).list(), []);
  fs.writeFileSync(hf, '坏掉的');
  assert.deepStrictEqual(createHistory(hf).list(), [], '文件坏了也能打开');
});

test('边录边写：按顺序追加，关掉后大小对；什么都没写就删掉空文件', async () => {
  const dir = path.join(tmp(), '录屏');
  const w = createWriter();
  const f = w.open(dir, '录屏 x', 'mp4');
  assert.ok(fs.existsSync(f.path));
  const chunks = Array.from({ length: 50 }, (_, i) => Buffer.alloc(1000 + i, i));
  await Promise.all(chunks.map((c, i) => w.append(f.id, i % 2 ? c : new Uint8Array(c).buffer)));
  const r = await w.close(f.id);
  assert.strictEqual(r.size, chunks.reduce((n, c) => n + c.length, 0));
  assert.ok(fs.readFileSync(f.path).equals(Buffer.concat(chunks)), '顺序没乱');
  await assert.rejects(w.append(f.id, Buffer.from('x')));
  assert.strictEqual(await w.close(f.id), null);

  const g = w.open(dir, '录屏 x', 'mp4');
  assert.strictEqual(path.basename(g.path), '录屏 x (2).mp4', '不覆盖');
  await w.abort(g.id);
  assert.ok(!fs.existsSync(g.path));
  assert.strictEqual(w.openCount, 0);
});
