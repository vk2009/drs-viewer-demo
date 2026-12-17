import { LIVE_INTERVAL_MS } from './config.js';

export class ApiError extends Error {}

function detailText(body, status) {
  const d = body?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return d.map(x => `${(x.loc || []).slice(1).join('.')}: ${x.msg}`).join('\n');
  return `Request failed (HTTP ${status})`;
}

async function request(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch (e) { throw new ApiError(`Could not reach the server: ${e.message}`); }
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(detailText(body, r.status));
  return body;
}

/** Try the API first, then the static sample so the viewer still works without a backend. */
export async function loadSample() {
  for (const [url, source] of [['api/sample', 'server · /api/sample'], ['sample.json', 'static · sample.json']]) {
    try { return { result: await request(url), source }; } catch { /* try next */ }
  }
  throw new ApiError('No data: start the server or run backend/drs_json.py to create viewer/sample.json.');
}

/**
 * Presets from the API, or -- with no backend, e.g. on GitHub Pages -- the precomputed presets.json
 * (written by backend/drs_json.py), whose entries carry their full analysis under `result`.
 * `serverAvailable` says which one it got.
 */
export async function loadPresets() {
  try { return { presets: await request('api/presets'), serverAvailable: true }; }
  catch { return { presets: await request('presets.json'), serverAvailable: false }; }
}

/** Real clips bundled with a static site (backend/demo_clip.py): { name: clip job + `overlay` }. {} if it has none. */
export const loadDemoClips = () => request('clips/index.json').catch(() => ({}));

export const analyze = body => request('api/analyze', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

/** PlayViz pixel track(s) -> 3D -> verdict. Body: { tracks: [{camera_id, csv}], impacts?, calibration?, fps?, speed_mph? } */
export const analyzeTrack = body => request('api/analyze-track', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

/** Upload one delivery's video; the server tracks it in the background. Returns the clip job. */
export function uploadClip(file, { batter = 'right', realFps, dedup = false } = {}) {
  const q = new URLSearchParams({ filename: file.name, batter, dedup: String(dedup) });
  if (realFps) q.set('real_fps', String(realFps));
  return request(`api/clips?${q}`, {
    method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file,
  });
}

export const getClip = id => request(`api/clips/${id}`);
export const listClips = () => request('api/clips');
/** PlayViz's video of the clip with the tracked ball drawn on: { frames, fps, width, height, frames_url }. */
export const getClipOverlay = id => request(`api/clips/${id}/overlay`);
export const cancelClip = id => request(`api/clips/${id}/cancel`, { method: 'POST' });
export const deleteClip = id => request(`api/clips/${id}`, { method: 'DELETE' });

export const setClipPitch = (id, corners, batter, { lengthM, widthM, realFps, topEdge = 'stumps', bottomEdge = 'line', behindM } = {}) =>
  request(`api/clips/${id}/pitch`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      corners, batter, length_m: lengthM || null, width_m: widthM || null, real_fps: realFps || null,
      top_edge: topEdge, bottom_edge: bottomEdge,
      pitch_end_behind_stumps_m: topEdge === 'pitch_end' ? behindM ?? null : null,
    }),
  });

/** Stream tracked points to /ws/track one at a time, like a live tracker would. */
export function openLive({ points, speed, onTracking, onResult, onError, onOpen, onClose }) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/track`);
  const sentAt = new Map();
  let timer = null;

  ws.onopen = () => {
    onOpen?.();
    ws.send(JSON.stringify({ type: 'reset', speed_mph: speed }));
    let k = 0;
    timer = setInterval(() => {
      if (k >= points.length) { clearInterval(timer); return; }
      sentAt.set(k, performance.now());
      ws.send(JSON.stringify({ type: 'point', p: points[k], seq: k }));
      k++;
    }, LIVE_INTERVAL_MS);
  };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    const rtt = sentAt.has(m.seq) ? performance.now() - sentAt.get(m.seq) : null;
    if (m.type === 'tracking') onTracking?.(m);
    else if (m.type === 'result') onResult?.(m, rtt);
    else if (m.type === 'error') onError?.(m.message);
  };
  ws.onerror = () => onError?.('Live demo needs the FastAPI server running.');
  ws.onclose = () => { clearInterval(timer); onClose?.(); };
  return { close: () => ws.close() };
}
