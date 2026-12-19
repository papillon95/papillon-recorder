// 选录制格式：优先 MP4（Windows、Mac 自带播放器都能直接放），不支持再用 WebM。界面和单元测试共用这一份。
export const VIDEO_TYPES = {
  withAudio: ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'],
  noAudio: ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
};
export const AUDIO_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

export function pickMime(isSupported, { video = true, audio = true } = {}) {
  const list = video ? VIDEO_TYPES[audio ? 'withAudio' : 'noAudio'] : AUDIO_TYPES;
  for (const t of list) {
    try { if (isSupported(t)) return t; } catch {}
  }
  return '';
}
export function extFor(mime, video) {
  const m = String(mime).toLowerCase();
  if (m.startsWith('video/mp4')) return 'mp4';
  if (m.startsWith('audio/mp4')) return 'm4a';
  return video ? 'webm' : 'weba';
}
