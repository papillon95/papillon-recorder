// 录制中的浮动条：显示时长、暂停 / 继续、停止
import { I, fillIcons } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const rc = window.rc;
let st = null;
function paint() {
  if (!st) return;
  const ms = (st.pausedAt || Date.now()) - st.startedAt - st.pausedMs;
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  $('time').textContent = h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  const what = st.kind === 'audio' ? '录音' : '录屏';
  $('what').textContent = st.pausedAt ? '已暂停' : '正在' + what;
  document.body.classList.toggle('paused', !!st.pausedAt);
  $('pause').innerHTML = st.pausedAt ? I.play : I.pause;
  $('pause').title = st.pausedAt ? '继续' : '暂停';
}
rc.on('state', (s) => { st = s; paint(); });
$('pause').onclick = () => rc.barCmd(st && st.pausedAt ? 'resume' : 'pause');
$('stop').onclick = () => rc.barCmd('stop');
fillIcons();
st = await rc.barState();
paint();
setInterval(paint, 250);
