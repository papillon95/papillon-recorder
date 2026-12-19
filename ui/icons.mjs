// 细线图标（和空间清理、快传同一种画法）
const SVG = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const I = {
  screen: SVG('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  window: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9 6.5h.01"/>'),
  mic: SVG('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  speaker: SVG('<path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>'),
  lock: SVG('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  refresh: SVG('<path d="M20 11a8 8 0 0 0-14.5-4.6M4 5v4h4M4 13a8 8 0 0 0 14.5 4.6M20 19v-4h-4"/>'),
  back: SVG('<path d="M15 5l-7 7 7 7"/>'),
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  play: SVG('<path d="M7 4.5v15l12.5-7.5z"/>'),
  pause: SVG('<path d="M8.5 5v14M15.5 5v14"/>'),
  stop: SVG('<rect x="6" y="6" width="12" height="12" rx="2"/>'),
  folder: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  trash: SVG('<path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  grip: SVG('<path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01"/>'),
};
export function fillIcons(root = document) {
  root.querySelectorAll('[data-i]').forEach((el) => { if (!el.firstElementChild) el.innerHTML = I[el.dataset.i] || ''; });
}
