// 录屏：录整个屏幕或某个窗口（可带麦克风、Windows 可带电脑声音），也能只录声音。
// 界面在 ui/ 里，用 rec://ui/ 加载；录制在界面里用 MediaRecorder 做，每秒把数据交给这里追加写进文件。
const { app, BrowserWindow, nativeTheme, protocol, ipcMain, dialog, shell, Menu, Tray, nativeImage, globalShortcut, desktopCapturer, systemPreferences, session, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { createHistory, createWriter, baseName, renameTarget, fmtDur } = require('./lib/core');
const { fixMp4Duration } = require('./lib/mp4fix');

const isMac = process.platform === 'darwin';
const UI = path.join(__dirname, 'ui');
const HOTKEY = 'CommandOrControl+Shift+2';

// 开发时用单独的数据目录跑测试实例：RECORDER_USER_DATA=/path
if (process.env.RECORDER_USER_DATA) app.setPath('userData', process.env.RECORDER_USER_DATA);
// 自动化测试：不碰真实屏幕和麦克风，用界面里画的假画面和假声音走同一套录制、写文件流程
const isTest = !app.isPackaged && process.env.RECORDER_TEST === '1';
if (isTest) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

protocol.registerSchemesAsPrivileged([{ scheme: 'rec', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ---------------- 设置 ----------------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = () => ({
  outDir: isTest ? path.join(app.getPath('userData'), 'out') : path.join(app.getPath('videos'), '录屏'),
  mode: 'screen', mic: true, sysAudio: !isMac, micId: '',
});
let settings = null;
function loadSettings() {
  try { settings = { ...DEFAULTS(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { settings = DEFAULTS(); }
}
function saveSettings(patch) {
  settings = { ...settings, ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  return settings;
}
let history = null;
const writer = createWriter();

// ---------------- 界面文件、录好的文件 ----------------
const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', woff2: 'font/woff2', svg: 'image/svg+xml' };
const MEDIA_TYPE = { mp4: 'video/mp4', m4a: 'audio/mp4', webm: 'video/webm', weba: 'audio/webm' };
function handleRec(req) {
  const u = new URL(req.url);
  // rec://media/<历史记录 id>：只能读历史里的文件，给界面里预览播放用
  if (u.host === 'media') {
    const it = history.get(decodeURIComponent(u.pathname.slice(1)));
    if (!it || !fs.existsSync(it.path)) return new Response('not found', { status: 404 });
    // 支持按段读取，预览时才能拖进度条
    const size = fs.statSync(it.path).size;
    const type = MEDIA_TYPE[path.extname(it.path).slice(1).toLowerCase()] || 'application/octet-stream';
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
    if (!m || (!m[1] && !m[2])) return new Response(Readable.toWeb(fs.createReadStream(it.path)), { headers: { 'content-type': type, 'content-length': String(size), 'accept-ranges': 'bytes' } });
    const start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
    const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start >= size || start > end) return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(it.path, { start, end })), { status: 206, headers: { 'content-type': type, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' } });
  }
  const p = path.normalize(path.join(UI, decodeURIComponent(u.pathname)));
  if (u.host !== 'ui' || !p.startsWith(UI + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return new Response('not found', { status: 404 });
  return new Response(fs.readFileSync(p), { headers: { 'content-type': MIME[path.extname(p).slice(1)] || 'application/octet-stream', 'cache-control': 'no-cache' } });
}

// ---------------- 窗口 ----------------
let win = null;
let bar = null;
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

// 和梭子一样不要系统标题栏：Mac 的红绿灯嵌在顶栏左边，Windows 的最小化 / 关闭按钮叠在顶栏右边（颜色跟着浅色 / 深色模式）
function frameOpts() {
  const dark = nativeTheme.shouldUseDarkColors;
  const bg = { backgroundColor: dark ? '#1a1a19' : '#f8f8f6' };
  if (process.platform === 'darwin') return { ...bg, titleBarStyle: 'hiddenInset' };
  return { ...bg, titleBarStyle: 'hidden', titleBarOverlay: overlay() };
}
const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#242423', symbolColor: '#d4d3ce', height: 48 } : { color: '#ffffff', symbolColor: '#3b3f45', height: 48 });
const webPrefs = () => ({ preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false });
function guard(wc) {
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e) => { if (!e.url.startsWith('rec://ui/')) e.preventDefault(); });
}

function createWindow() {
  win = new BrowserWindow({
    width: 980, height: 680, minWidth: 820, minHeight: 560,
    title: '录屏', ...frameOpts(), show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: webPrefs(),
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; closeBar(); });
  guard(win.webContents);
  win.loadURL('rec://ui/index.html');
}
function showWin() {
  if (!win) return createWindow();
  if (rec) return; // 正在录：主窗口收起来了，只留浮动条
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// 录制中的浮动条：小小一条放在屏幕上方正中，显示时长、暂停 / 继续、停止；不会被录进视频里
function openBar() {
  if (bar && !bar.isDestroyed()) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const W = 304, H = 52;
  bar = new BrowserWindow({
    width: W, height: H, x: Math.round(wa.x + (wa.width - W) / 2), y: wa.y + 14,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    hasShadow: false, alwaysOnTop: true, show: false, skipTaskbar: false, title: '录屏 · 正在录',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: webPrefs(),
  });
  bar.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bar.setContentProtection(true);
  bar.once('ready-to-show', () => bar && bar.showInactive());
  bar.on('closed', () => { bar = null; if (rec) send('cmd', 'stop'); }); // 浮动条被关掉也当作停止
  guard(bar.webContents);
  bar.loadURL('rec://ui/bar.html');
}
function closeBar() {
  if (!bar || bar.isDestroyed()) { bar = null; return; }
  const b = bar;
  bar = null;
  b.destroy();
}

// ---------------- 正在录：托盘 / 菜单栏、快捷键 ----------------
let rec = null; // { kind, startedAt, pausedMs, pausedAt }
let tray = null;
let tick = null;
let quitAfter = false;
const elapsed = () => (rec ? (rec.pausedAt || Date.now()) - rec.startedAt - rec.pausedMs : 0);
const hotkeyLabel = () => ((isTest && process.env.RECORDER_FAKE_PLATFORM ? process.env.RECORDER_FAKE_PLATFORM === 'darwin' : isMac) ? '⌘⇧2' : 'Ctrl+Shift+2');
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: rec && rec.pausedAt ? '继续录制' : '暂停', click: () => send('cmd', rec && rec.pausedAt ? 'resume' : 'pause') },
    { label: `停止并保存（${hotkeyLabel()}）`, click: () => send('cmd', 'stop') },
  ]);
}
function refreshTray() {
  if (!tray || !rec) return;
  const t = fmtDur(elapsed());
  const what = rec.kind === 'audio' ? '录音' : '录屏';
  tray.setToolTip(rec.pausedAt ? `${what}已暂停 ${t}` : `正在${what} ${t}`);
  if (isMac) tray.setTitle(' ' + t, { fontType: 'monospacedDigit' });
}
function startTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', isMac ? 'tray-rec.png' : 'tray-rec-win.png'));
  tray = new Tray(icon);
  tray.setContextMenu(trayMenu());
  if (!isMac) tray.on('click', () => tray.popUpContextMenu());
  refreshTray();
  tick = setInterval(refreshTray, 1000);
}
function stopTray() {
  clearInterval(tick);
  tick = null;
  if (tray) { tray.destroy(); tray = null; }
}

// ---------------- 屏幕、麦克风权限（Mac） ----------------
function perm() {
  if (isTest) return { screen: process.env.RECORDER_FAKE_PERM || 'granted', mic: 'granted' };
  if (!isMac) return { screen: 'granted', mic: 'granted' };
  return { screen: systemPreferences.getMediaAccessStatus('screen'), mic: systemPreferences.getMediaAccessStatus('microphone') };
}
const PANES = { screen: 'Privacy_ScreenCapture', mic: 'Privacy_Microphone' };
async function openPermPane(kind) {
  if (isTest) return 'test';
  if (isMac) {
    // 先试着取一次屏幕列表：第一次会弹系统提示，并把「录屏」加进系统设置的列表里，用户只要打开开关
    if (kind === 'screen') { try { await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }); } catch {} }
    return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PANES[kind] || PANES.screen}`);
  }
  return shell.openExternal(kind === 'mic' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy');
}

// 测试模式下给一份假的屏幕 / 窗口列表（不调用 desktopCapturer，免得弹权限）
const FAKE_SOURCES = [
  { id: 'screen:fake:0', name: '整个屏幕', kind: 'screen' },
  { id: 'window:fake:1', name: '梭子', kind: 'window' },
  { id: 'window:fake:2', name: '季度汇报.pptx - PowerPoint', kind: 'window' },
  { id: 'window:fake:3', name: '会议记录 - 记事本', kind: 'window' },
  { id: 'window:fake:4', name: '产品原型 - Google Chrome', kind: 'window' },
];
async function listSources() {
  if (isTest) return FAKE_SOURCES.map((s) => ({ ...s, thumb: null, icon: null }));
  const mine = new Set([win, bar].filter((w) => w && !w.isDestroyed()).map((w) => w.getMediaSourceId()));
  const srcs = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 400, height: 250 }, fetchWindowIcons: true });
  const screens = srcs.filter((s) => s.id.startsWith('screen:'));
  return srcs
    .filter((s) => !mine.has(s.id) && s.name && !(s.id.startsWith('window:') && s.thumbnail.isEmpty()))
    .map((s) => ({
      id: s.id,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      name: s.id.startsWith('screen:') ? (screens.length > 1 ? `屏幕 ${screens.indexOf(s) + 1}` : '整个屏幕') : s.name,
      thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: 32 }).toDataURL() : null,
    }));
}
let chosen = null; // 界面选好的 { id, sysAudio }，getDisplayMedia 时用

// ---------------- 给界面用的本机功能 ----------------
function handle(ch, fn) {
  ipcMain.handle(ch, (e, ...a) => {
    if (!e.senderFrame || !e.senderFrame.url.startsWith('rec://ui/')) throw new Error('forbidden');
    return fn(e, ...a);
  });
}
const pubSettings = () => ({ ...settings, platform: (isTest && process.env.RECORDER_FAKE_PLATFORM) || process.platform, version: app.getVersion(), test: isTest, hotkey: hotkeyLabel() });
const itemOf = (id) => { const it = history.get(String(id)); if (!it) throw new Error('找不到这个文件'); return it; };
function setupIpc() {
  handle('settings', () => pubSettings());
  handle('settings:set', (_e, p) => {
    const ok = {};
    if (p.mode === 'screen' || p.mode === 'audio') ok.mode = p.mode;
    for (const k of ['mic', 'sysAudio']) if (k in p) ok[k] = !!p[k];
    if ('micId' in p) ok.micId = String(p.micId || '');
    saveSettings(ok);
    return pubSettings();
  });
  handle('pickOut', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: fs.existsSync(settings.outDir) ? settings.outDir : app.getPath(isTest ? 'userData' : 'videos') });
    if (r.canceled) return null;
    saveSettings({ outDir: r.filePaths[0] });
    return pubSettings();
  });
  handle('openOut', () => { fs.mkdirSync(settings.outDir, { recursive: true }); return isTest ? '' : shell.openPath(settings.outDir); });

  handle('perm', () => perm());
  handle('perm:open', (_e, kind) => openPermPane(kind));
  handle('perm:askMic', async () => (isMac && !isTest ? systemPreferences.askForMediaAccess('microphone') : true));
  handle('relaunch', () => { if (!isTest) { app.relaunch(); app.exit(0); } });
  handle('sources', () => listSources());
  handle('choose', (_e, c) => { chosen = c && c.id ? { id: String(c.id), sysAudio: !!c.sysAudio } : null; return true; });

  // 写文件
  handle('file:open', (_e, kind, ext) => writer.open(settings.outDir, baseName(kind), /^[a-z0-9]{2,4}$/.test(ext) ? ext : 'webm'));
  handle('file:write', (_e, id, buf) => writer.append(String(id), Buffer.from(buf)));
  handle('file:abort', (_e, id) => writer.abort(String(id)));
  handle('file:close', async (_e, id, meta = {}) => {
    const r = await writer.close(String(id));
    if (!r) return null;
    let duration = Math.max(0, +meta.duration || 0);
    // MP4 补上总时长，播放器才能显示总长、拖进度条
    if (/\.(mp4|m4a)$/i.test(r.path)) { try { duration = fixMp4Duration(r.path) || duration; } catch {} }
    return history.add({ path: r.path, name: path.basename(r.path), size: r.size, kind: meta.kind === 'audio' ? 'audio' : 'screen', duration, mime: String(meta.mime || ''), at: Date.now() });
  });

  // 录制开始 / 状态 / 结束
  handle('rec:begin', (_e, kind) => {
    rec = { kind: kind === 'audio' ? 'audio' : 'screen', startedAt: Date.now(), pausedMs: 0, pausedAt: 0 };
    openBar();
    startTray();
    globalShortcut.unregister(HOTKEY);
    const hotkeyOk = globalShortcut.register(HOTKEY, () => send('cmd', 'stop'));
    if (win && !win.isDestroyed()) win.hide();
    return { hotkeyOk };
  });
  handle('rec:state', (_e, s) => {
    if (!rec) return;
    rec = { ...rec, startedAt: +s.startedAt || rec.startedAt, pausedMs: +s.pausedMs || 0, pausedAt: +s.pausedAt || 0 };
    if (bar && !bar.isDestroyed()) bar.webContents.send('state', rec);
    if (tray) tray.setContextMenu(trayMenu());
    refreshTray();
  });
  handle('rec:end', () => {
    rec = null;
    globalShortcut.unregister(HOTKEY);
    stopTray();
    closeBar();
    if (quitAfter) return setTimeout(() => app.quit(), 50);
    showWin();
  });
  handle('bar:state', () => rec);
  handle('bar:cmd', (_e, c) => { if (['pause', 'resume', 'stop'].includes(c)) send('cmd', c); });

  // 历史
  handle('history', () => history.list());
  handle('item:play', (_e, id) => (isTest ? '' : shell.openPath(itemOf(id).path)));
  handle('item:show', (_e, id) => { if (!isTest) shell.showItemInFolder(itemOf(id).path); });
  handle('item:rename', (_e, id, name) => {
    const it = itemOf(id);
    const to = renameTarget(it.path, name);
    if (!to) throw new Error('名字不能为空');
    if (to !== it.path) fs.renameSync(it.path, to);
    return history.update(it.id, { path: to, name: path.basename(to) });
  });
  handle('item:trash', async (_e, id) => {
    const it = itemOf(id);
    if (fs.existsSync(it.path)) {
      if (isTest) {
        // 测试时不动真实的废纸篓：挪到测试数据目录里的假回收站
        const t = path.join(app.getPath('userData'), 'test-trash');
        fs.mkdirSync(t, { recursive: true });
        fs.renameSync(it.path, path.join(t, path.basename(it.path)));
      } else await shell.trashItem(it.path);
    }
    history.remove(it.id);
    return true;
  });
}

// ---------------- 启动 ----------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWin());
  app.whenReady().then(() => {
    nativeTheme.on('updated', () => { if (process.platform !== 'darwin' && win && !win.isDestroyed()) win.setTitleBarOverlay(overlay()); });
    loadSettings();
    history = createHistory(path.join(app.getPath('userData'), 'history.json'));
    protocol.handle('rec', (req) => handleRec(req));
    const ses = session.defaultSession;
    const fromUi = (wc, url) => String(url || (wc && wc.getURL()) || '').startsWith('rec://ui/');
    ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(fromUi(wc, details.requestingUrl) && ['media', 'display-capture'].includes(permission)));
    ses.setPermissionCheckHandler((wc, permission, origin) => String(origin || '').startsWith('rec://') && ['media', 'display-capture'].includes(permission));
    // 界面调用 getDisplayMedia 时，用户在我们自己的列表里选好的屏幕 / 窗口；Windows 可以顺带录电脑声音
    ses.setDisplayMediaRequestHandler(async (req, cb) => {
      const want = chosen;
      chosen = null;
      if (isTest || !req.frame || !String(req.frame.url).startsWith('rec://ui/')) return cb({});
      try {
        const srcs = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        const src = (want && srcs.find((s) => s.id === want.id)) || srcs.find((s) => s.id.startsWith('screen:'));
        if (!src) return cb({});
        cb({ video: src, ...(want && want.sysAudio && !isMac ? { audio: 'loopback' } : {}) });
      } catch { cb({}); }
    });
    setupIpc();
    if (!isMac) Menu.setApplicationMenu(null);
    createWindow();
    app.on('activate', () => showWin());
  });
  // 正在录的时候退出：先停下来把文件存好再退
  app.on('before-quit', (e) => {
    if (rec && win && !win.isDestroyed() && !quitAfter) { e.preventDefault(); quitAfter = true; send('cmd', 'stop'); setTimeout(() => app.exit(0), 8000); }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
