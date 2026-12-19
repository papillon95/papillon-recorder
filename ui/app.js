// 录屏界面：选录什么、倒数、用 MediaRecorder 录、每秒把数据交给主进程写文件、录完显示文件和历史
import { I, fillIcons } from './icons.mjs';
import { pickMime, extFor } from './mime.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');
const pad = (n) => String(n).padStart(2, '0');
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600); return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rc = window.rc;

function toast(text, actions = [], ms = 5000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span class="t">${esc(text)}</span>`;
  for (const a of actions) {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.onclick = () => { a.fn(); el.remove(); };
    el.appendChild(b);
  }
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
function when(t) {
  const d = new Date(t);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d >= today) return '今天 ' + hm;
  if (d >= today - 864e5) return '昨天 ' + hm;
  return (d.getFullYear() === today.getFullYear() ? '' : d.getFullYear() + '-') + `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

let S = await rc.settings();
let P = await rc.perm();
const isMac = S.platform === 'darwin';
const FM = isMac ? '访达' : '文件资源管理器';
const TRASH = isMac ? '废纸篓' : '回收站';
let sources = [];
let macNoScreen = false; // Mac 上系统说已允许、却一个屏幕都读不到：多半是权限没真正生效，按没权限提示
let srcId = '';
let H = [];
let detail = null; // 正在看的录好的文件
let cur = null; // 正在录

// ---------------- 准备录：模式、来源、声音 ----------------
function paintSettings() {
  $('outDir').textContent = '\u200e' + S.outDir + '\u200e'; // 从右往左截断时，开头结尾的斜杠不跑位
  $('outDir').title = S.outDir;
  $('ver').textContent = 'v' + S.version;
}
function paintHome() {
  const screenMode = S.mode === 'screen';
  document.querySelectorAll('.mode').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  const needPerm = screenMode && (P.screen !== 'granted' || macNoScreen);
  $('permCard').hidden = !needPerm;
  $('srcCard').hidden = !screenMode || needPerm;
  $('audCard').hidden = screenMode;
  $('mic').checked = S.mic;
  $('micSel').disabled = !S.mic;
  // Mac 录不了电脑里播放的声音
  $('sys').checked = !isMac && S.sysAudio;
  $('sys').disabled = isMac;
  $('sysRow').classList.toggle('off', isMac);
  $('sysTip').textContent = isMac ? 'Mac 不支持录电脑里播放的声音' : '视频、会议里别人说话的声音';
  $('sysRow').title = isMac ? 'Mac 不让软件直接录电脑里播放的声音。开会时打开麦克风，能录到你这边说话和外放出来的声音。' : '';
  const hasSound = S.mic || (!isMac && S.sysAudio);
  $('startLabel').textContent = screenMode ? '开始录屏' : '开始录音';
  $('start').disabled = !!cur || needPerm || (screenMode ? !srcId : !hasSound);
  $('goTip').innerHTML = !screenMode && !hasSound
    ? '麦克风和电脑声音至少打开一个'
    : `倒数 3 秒后开始<br>录的时候按 <kbd>${esc(S.hotkey)}</kbd> 停止`;
}

// 测试模式下的假缩略图（不碰真实屏幕）
function fakeThumb(i, name) {
  const c = document.createElement('canvas');
  c.width = 320; c.height = 200;
  const g = c.getContext('2d');
  const hues = [215, 25, 150, 280, 350];
  const gr = g.createLinearGradient(0, 0, 320, 200);
  gr.addColorStop(0, `hsl(${hues[i % 5]} 55% 62%)`);
  gr.addColorStop(1, `hsl(${hues[i % 5] + 30} 50% 45%)`);
  g.fillStyle = gr; g.fillRect(0, 0, 320, 200);
  g.fillStyle = 'rgba(255,255,255,.92)';
  if (i === 0) { g.fillRect(0, 0, 320, 12); g.fillRect(40, 40, 140, 100); g.fillRect(150, 70, 140, 100); }
  else { g.fillRect(24, 22, 272, 156); g.fillStyle = 'rgba(0,0,0,.08)'; g.fillRect(24, 22, 272, 18); for (let k = 0; k < 6; k++) g.fillRect(40, 56 + k * 18, 120 + ((k * 37) % 110), 7); }
  return c.toDataURL();
}
async function loadSources() {
  if (S.mode !== 'screen' || P.screen !== 'granted') return;
  $('srcs').innerHTML = '<p class="muted pad">正在找屏幕和窗口…</p>';
  try { sources = await rc.sources(); } catch (e) { sources = []; toast('找不到可以录的屏幕：' + (e.message || e)); }
  if (S.test) sources = sources.map((s, i) => ({ ...s, thumb: fakeThumb(i, s.name) }));
  macNoScreen = isMac && !S.test && !sources.some((s) => s.kind === 'screen');
  if (!sources.some((s) => s.id === srcId)) srcId = sources[0] ? sources[0].id : '';
  paintSources();
  paintHome();
}
function paintSources() {
  $('srcs').innerHTML = sources.length
    ? sources.map((s) => `<button class="src ${s.id === srcId ? 'on' : ''}" data-src="${esc(s.id)}" title="${esc(s.name)}">
        <span class="th">${s.thumb ? `<img src="${s.thumb}" alt="">` : `<span class="ph">${I[s.kind]}</span>`}</span>
        <span class="sn">${s.icon ? `<img src="${s.icon}" alt="">` : `<span class="k">${I[s.kind]}</span>`}<span class="t">${esc(s.name)}</span></span>
      </button>`).join('')
    : '<p class="muted pad">没找到可以录的屏幕或窗口，点右上角「刷新」再试试</p>';
  const s = sources.find((x) => x.id === srcId);
  $('srcTip').textContent = s ? `已选：${s.name}` : '点一下选中';
}
$('srcs').addEventListener('click', (e) => {
  const b = e.target.closest('.src');
  if (!b) return;
  srcId = b.dataset.src;
  paintSources();
  paintHome();
});
$('refresh').onclick = loadSources;
document.querySelectorAll('.mode').forEach((b) => (b.onclick = async () => {
  S = await rc.setSettings({ mode: b.dataset.mode });
  paintHome();
  if (S.mode === 'screen' && !sources.length) loadSources();
}));

async function loadMics() {
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications'); } catch {}
  $('micSel').innerHTML = '<option value="">系统默认麦克风</option>' + devs.map((d) => `<option value="${esc(d.deviceId)}" ${d.deviceId === S.micId ? 'selected' : ''}>${esc(d.label)}</option>`).join('');
  $('micSel').hidden = devs.length < 2;
  $('micTip').hidden = !$('micSel').hidden;
}
$('micSel').onchange = async (e) => { S = await rc.setSettings({ micId: e.target.value }); };
$('mic').onchange = async (e) => {
  S = await rc.setSettings({ mic: e.target.checked });
  paintHome();
  if (S.mic && isMac && !S.test) {
    if (!(await rc.askMic())) toast('麦克风没有打开权限，录不到你说话的声音', [{ label: '打开系统设置', fn: () => rc.openPerm('mic') }], 9000);
    else loadMics();
  }
};
$('sys').onchange = async (e) => { S = await rc.setSettings({ sysAudio: e.target.checked }); paintHome(); };
$('permOpen').onclick = () => rc.openPerm('screen');
$('permRelaunch').onclick = async () => { P = await rc.perm(); if (P.screen === 'granted' && !macNoScreen) { paintHome(); loadSources(); } else rc.relaunch(); }; // 刚开的权限要重开软件才生效
navigator.mediaDevices.addEventListener('devicechange', loadMics);

// ---------------- 取画面和声音 ----------------
// 测试专用：canvas 画的动画 + 振荡器的声音，代替屏幕和麦克风
function fakeSource({ video, audio }) {
  const out = { video: null, audios: [], stops: [] };
  if (video) {
    const c = document.createElement('canvas');
    c.width = 1280; c.height = 720;
    const g = c.getContext('2d');
    let f = 0;
    const draw = () => {
      f++;
      g.fillStyle = `hsl(${(f * 3) % 360} 60% 50%)`; g.fillRect(0, 0, 1280, 720);
      g.fillStyle = '#fff'; g.font = 'bold 120px sans-serif'; g.fillText((f / 30).toFixed(1) + 's', 420, 400);
      g.beginPath(); g.arc(640 + Math.sin(f / 10) * 400, 600, 50, 0, 7); g.fill();
    };
    draw();
    const t = setInterval(draw, 33);
    const s = c.captureStream(30);
    out.video = s.getVideoTracks()[0];
    out.stops.push(() => clearInterval(t));
  }
  if (audio) {
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    osc.frequency.value = 440;
    const gain = ac.createGain();
    gain.gain.value = 0.2;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    out.audios.push(dest.stream.getAudioTracks()[0]);
    out.stops.push(() => ac.close());
  }
  return out;
}
const MAXV = { width: { max: 1920 }, height: { max: 1200 }, frameRate: { ideal: 30, max: 30 } };
async function displayStream(id, sysAudio) {
  await rc.choose({ id, sysAudio });
  return navigator.mediaDevices.getDisplayMedia({ video: MAXV, audio: !!sysAudio });
}
function friendly(e, what) {
  const n = e && e.name;
  if (what === 'mic') {
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return '没找到麦克风，插好再试试';
    if (n === 'NotAllowedError') return isMac ? '麦克风没有权限：在「系统设置 → 隐私与安全性 → 麦克风」里打开「录屏」' : '麦克风被系统关掉了：在「设置 → 隐私和安全性 → 麦克风」里允许桌面应用使用麦克风';
    if (n === 'NotReadableError') return '麦克风被别的软件占着，关掉它再试试';
    return '打不开麦克风：' + (e.message || n);
  }
  if (n === 'NotAllowedError') return isMac ? '没有录屏权限：在「系统设置 → 隐私与安全性 → 屏幕与系统录音」里打开「录屏」' : '这个屏幕或窗口录不了，换一个试试';
  return '开始不了：' + ((e && e.message) || n || e);
}
async function grab(mode) {
  const wantMic = S.mic;
  const wantSys = !isMac && S.sysAudio;
  if (S.test) return fakeSource({ video: mode === 'screen', audio: wantMic || wantSys });
  const out = { video: null, audios: [], stops: [] };
  const stopAll = (s) => out.stops.push(() => s.getTracks().forEach((t) => t.stop()));
  try {
    if (mode === 'screen') {
      const ds = await displayStream(srcId, wantSys);
      stopAll(ds);
      out.video = ds.getVideoTracks()[0];
      out.audios.push(...ds.getAudioTracks());
    } else if (wantSys) {
      // 只录声音时也要借用整个屏幕的通道才能拿到电脑声音，画面马上关掉
      const scr = sources.find((s) => s.kind === 'screen');
      const ds = await displayStream(scr ? scr.id : '', true);
      ds.getVideoTracks().forEach((t) => t.stop());
      stopAll(ds);
      out.audios.push(...ds.getAudioTracks());
      if (!ds.getAudioTracks().length) toast('没拿到电脑声音，这次只录麦克风');
    }
  } catch (e) {
    out.stops.forEach((f) => f());
    if (mode === 'screen' || !wantMic) throw new Error(friendly(e, 'screen'));
  }
  if (wantMic) {
    try {
      const ms = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: S.micId ? { exact: S.micId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      stopAll(ms);
      out.audios.push(...ms.getAudioTracks());
    } catch (e) {
      if (mode === 'audio' && !out.audios.length) { out.stops.forEach((f) => f()); throw new Error(friendly(e, 'mic')); }
      toast(friendly(e, 'mic') + '。这次先不录麦克风', [], 8000);
    }
  }
  return out;
}
// 麦克风和电脑声音混成一条（MediaRecorder 只录第一条声音）
function mixAudio(src) {
  if (src.audios.length <= 1) return src.audios;
  const ac = new AudioContext();
  const dest = ac.createMediaStreamDestination();
  for (const t of src.audios) ac.createMediaStreamSource(new MediaStream([t])).connect(dest);
  src.stops.push(() => ac.close());
  return dest.stream.getAudioTracks();
}

// ---------------- 倒数 ----------------
let cdCancel = null;
async function countdown() {
  $('cd').hidden = false;
  let stop = false;
  cdCancel = () => { stop = true; };
  for (let n = 3; n >= 1 && !stop; n--) {
    $('cdNum').textContent = n;
    $('cdNum').style.animation = 'none'; void $('cdNum').offsetWidth; $('cdNum').style.animation = '';
    for (let k = 0; k < 10 && !stop; k++) await sleep(100);
  }
  $('cd').hidden = true;
  cdCancel = null;
  return !stop;
}
$('cdCancel').onclick = () => cdCancel && cdCancel();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cdCancel) cdCancel(); });

// ---------------- 录 ----------------
async function start() {
  if (cur) return;
  const mode = S.mode;
  $('start').disabled = true;
  let src;
  try { src = await grab(mode); } catch (e) { toast(e.message, [], 9000); paintHome(); return; }
  const stopSrc = () => src.stops.forEach((f) => { try { f(); } catch {} });
  const tracks = [...(src.video ? [src.video] : []), ...mixAudio(src)];
  const hasAudio = tracks.length > (src.video ? 1 : 0);
  if (!tracks.length) { stopSrc(); toast('没有可以录的画面或声音'); paintHome(); return; }
  const mime = pickMime((t) => MediaRecorder.isTypeSupported(t), { video: !!src.video, audio: hasAudio });
  const kind = mode === 'audio' ? 'audio' : 'screen';
  cur = { kind, mime, starting: true };
  $('cdTip').textContent = kind === 'audio' ? '马上开始录音' : '马上开始录屏，窗口会收成一个小条';
  if (!(await countdown())) { stopSrc(); cur = null; paintHome(); return; }

  let file;
  try { file = await rc.fileOpen(kind, extFor(mime, !!src.video)); } catch (e) { stopSrc(); cur = null; toast('没法在保存的文件夹里建文件：' + (e.message || e) + '。点下面的「更改」换个文件夹'); paintHome(); return; }
  const st = { startedAt: 0, pausedMs: 0, pausedAt: 0 };
  const r = await rc.begin(kind);
  await sleep(350); // 等主窗口收起来再开始，免得录进去
  const mr = new MediaRecorder(new MediaStream(tracks), { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 4_000_000, audioBitsPerSecond: 128_000, videoKeyFrameIntervalDuration: 2000 }); // 每 2 秒一个关键帧：MP4 才会一段段及时写进硬盘，不在内存里攒
  let chain = Promise.resolve();
  let bytes = 0;
  let werr = null;
  mr.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    const blob = e.data;
    chain = chain.then(async () => {
      if (werr) return;
      await rc.fileWrite(file.id, await blob.arrayBuffer());
      bytes += blob.size;
    }).catch((err) => { werr = err; stop(); });
  };
  const done = new Promise((res) => (mr.onstop = res));
  cur = { kind, mime, mr, st, file, done: null };
  mr.start(1000); // 每秒交一块数据，直接写进硬盘
  st.startedAt = Date.now();
  rc.state(st);
  if (!r.hotkeyOk) toast(`快捷键 ${S.hotkey} 被别的软件占用了，用浮动条上的「停止」结束`, [], 8000);
  for (const t of tracks) t.addEventListener('ended', () => stop()); // 被录的窗口关掉了、屏幕断开了

  cur.done = (async () => {
    await done;
    const ms = Date.now() - st.startedAt - st.pausedMs - (st.pausedAt ? Date.now() - st.pausedAt : 0);
    stopSrc();
    await chain;
    let item = null;
    if (werr || !bytes) {
      await rc.fileAbort(file.id);
      toast(werr ? '保存失败：' + (werr.message || werr) + '（硬盘满了？）' : '什么都没录到', [], 9000);
    } else item = await rc.fileClose(file.id, { kind, duration: ms, mime });
    cur = null;
    await rc.end();
    await loadHistory();
    if (item) openDetail(item, true);
    else paintHome();
    return item;
  })();
}
function stop() {
  if (!cur || !cur.mr || cur.mr.state === 'inactive') return;
  cur.mr.stop();
}
function pause() {
  if (!cur || !cur.mr || cur.mr.state !== 'recording') return;
  cur.mr.pause();
  cur.st.pausedAt = Date.now();
  rc.state(cur.st);
}
function resume() {
  if (!cur || !cur.mr || cur.mr.state !== 'paused') return;
  cur.st.pausedMs += Date.now() - cur.st.pausedAt;
  cur.st.pausedAt = 0;
  cur.mr.resume();
  rc.state(cur.st);
}
rc.on('cmd', (c) => ({ stop, pause, resume })[c]?.());
$('start').onclick = start;

// ---------------- 录好的文件 ----------------
async function loadHistory() {
  H = await rc.history();
  paintHistory();
}
function paintHistory() {
  $('hist').innerHTML = H.length
    ? H.map((h) => `<div class="hrow ${detail && detail.id === h.id ? 'on' : ''}" data-id="${h.id}">
        <span class="hi ${h.kind}">${h.kind === 'audio' ? I.mic : I.screen}</span>
        <span class="hm"><span class="nm" title="${esc(h.name)}">${esc(h.name)}</span><small>${dur(h.duration)} · ${fmt(h.size)} · ${when(h.at)}</small></span>
        <span class="ha"><button class="ib" data-act="show" title="在${FM}中显示">${I.folder}</button><button class="ib" data-act="trash" title="移到${TRASH}">${I.trash}</button></span>
      </div>`).join('')
    : `<div class="empty"><span>${I.screen}</span><p>还没有录过</p><p class="muted">录好的文件会出现在这里</p></div>`;
}
$('hist').addEventListener('click', (e) => {
  const row = e.target.closest('.hrow');
  if (!row) return;
  const h = H.find((x) => x.id === row.dataset.id);
  if (!h) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'show') return rc.show(h.id);
  if (act === 'trash') return trash(h);
  openDetail(h, false);
});
async function trash(h) {
  try {
    await rc.trash(h.id);
    toast(`已移到${TRASH}：${h.name}`);
  } catch (e) { toast('删不掉：' + (e.message || e)); }
  if (detail && detail.id === h.id) closeDetail();
  await loadHistory();
}
function splitName(n) { const i = n.lastIndexOf('.'); return i > 0 ? [n.slice(0, i), n.slice(i)] : [n, '']; }
function openDetail(h, fresh) {
  detail = h;
  $('home').hidden = true;
  $('done').hidden = false;
  $('doneOk').hidden = !fresh;
  const src = `rec://media/${encodeURIComponent(h.id)}?v=${encodeURIComponent(h.name)}`;
  $('pv').className = 'pv ' + h.kind;
  $('pv').innerHTML = h.kind === 'audio'
    ? `<div class="apv"><span>${I.mic}</span><audio controls preload="metadata" src="${src}"></audio></div>`
    : `<video controls preload="metadata" src="${src}"></video>`;
  const [b, ext] = splitName(h.name);
  $('nm').value = b;
  $('ext').textContent = ext;
  $('meta').textContent = `${h.kind === 'audio' ? '录音' : '录屏'} · 时长 ${dur(h.duration)} · ${fmt(h.size)} · ${when(h.at)}`;
  paintHistory();
}
function closeDetail() {
  detail = null;
  $('pv').innerHTML = '';
  $('done').hidden = true;
  $('home').hidden = false;
  paintHistory();
  paintHome();
}
$('back').onclick = closeDetail;
$('play').onclick = () => detail && rc.play(detail.id);
$('showIt').onclick = () => detail && rc.show(detail.id);
$('delIt').onclick = () => detail && trash(detail);
async function doRename() {
  if (!detail) return;
  const [b] = splitName(detail.name);
  const v = $('nm').value.trim();
  if (!v || v === b) return;
  try {
    const it = await rc.rename(detail.id, v);
    detail = it;
    $('nm').value = splitName(it.name)[0];
    toast('已改名为：' + it.name);
    await loadHistory();
  } catch (e) { toast('改不了名字：' + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); $('nm').value = b; }
}
$('rename').onclick = doRename;
$('nm').addEventListener('keydown', (e) => { if (e.key === 'Enter') doRename(); if (e.key === 'Escape') $('nm').value = splitName(detail.name)[0]; });

// ---------------- 保存位置 ----------------
$('chOut').onclick = async () => { const s = await rc.pickOut(); if (s) { S = s; paintSettings(); } };
$('openOut').onclick = () => rc.openOut();
window.addEventListener('focus', async () => {
  if (cur || S.mode !== 'screen') return;
  const p = await rc.perm();
  if (p.screen !== P.screen) { P = p; paintHome(); loadSources(); }
});

$('showLabel').textContent = `在${FM}中显示`;
$('delLabel').textContent = `移到${TRASH}`;
fillIcons();
paintSettings();
paintHome();
loadSources();
loadMics();
loadHistory();

// 自动化测试用
window.__rec = { start, stop, pause, resume, get cur() { return cur; }, get H() { return H; }, openDetail, closeDetail, loadHistory };
