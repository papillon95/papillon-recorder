// 录屏界面（rec://ui/）用的本机功能
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'rec:' && location.host === 'ui') {
  const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
  document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add(process.platform === 'darwin' ? 'os-mac' : 'os-win'), { once: true });
  contextBridge.exposeInMainWorld('rc', {
    settings: () => call('settings'),
    setSettings: (p) => call('settings:set', p),
    pickOut: () => call('pickOut'),
    openOut: () => call('openOut'),
    perm: () => call('perm'),
    openPerm: (kind) => call('perm:open', kind),
    askMic: () => call('perm:askMic'),
    relaunch: () => call('relaunch'),
    sources: () => call('sources'),
    choose: (c) => call('choose', c),
    fileOpen: (kind, ext) => call('file:open', kind, ext),
    fileWrite: (id, buf) => call('file:write', id, buf),
    fileAbort: (id) => call('file:abort', id),
    fileClose: (id, meta) => call('file:close', id, meta),
    begin: (kind) => call('rec:begin', kind),
    state: (s) => call('rec:state', s),
    end: () => call('rec:end'),
    barState: () => call('bar:state'),
    barCmd: (c) => call('bar:cmd', c),
    history: () => call('history'),
    play: (id) => call('item:play', id),
    show: (id) => call('item:show', id),
    rename: (id, name) => call('item:rename', id, name),
    trash: (id) => call('item:trash', id),
    on: (ch, fn) => { if (ch === 'cmd' || ch === 'state') ipcRenderer.on(ch, (_e, d) => fn(d)); },
  });
}
