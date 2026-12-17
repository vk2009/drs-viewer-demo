// The tracked clip: PlayViz's own video of the clip with the ball it tracked drawn on (trail, boxes, impacts) --
// what the vision saw, before any 3D. Plays its frames (served as JPEGs: PlayViz writes a codec browsers can't
// play) and downloads them as an H.264 MP4 encoded in the browser, like the replay video.
import * as api from './api.js';
import { $ } from './ui.js';
import { canRecord, loadClipFrames, pickCodec, MUXER_URL, RecordCancelled } from './recorder.js';

const even = v => Math.max(2, Math.round(v / 2) * 2);

export function initTrackedPlayer() {
  let clip = null, info = null, blobs = null;   // the clip shown, its video's {frames, fps, ...}, frame JPEGs
  let n = 1, shown = 0, playing = false, last = 0, carry = 0, abort = null, loadId = 0;
  const canvas = $('tracked-canvas'), g = canvas.getContext('2d');
  const rate = () => +$('tracked-rate').value;
  const status = (text, f) => {
    $('tracked-status').textContent = text;
    $('tracked-progress').hidden = f == null;
    if (f != null) $('tracked-progress').value = f;
  };

  async function draw(k) {
    if (!blobs?.has(k) || shown === k) return;
    shown = k;
    const bmp = await createImageBitmap(blobs.get(k));
    if (shown === k) g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
  }
  function show(k) {
    n = Math.min(Math.max(1, k), info.frames);
    $('tracked-scrub').value = n;
    $('tracked-frame').textContent = `frame ${n} / ${info.frames}`;
    draw(n);
  }
  function setPlaying(on) {
    playing = on && !!info;
    $('tracked-play').textContent = playing ? 'Pause' : 'Play';
    if (playing) {
      if (n >= info.frames) show(1);
      last = performance.now(); carry = 0;
      requestAnimationFrame(tick);
    }
  }
  function tick(now) {
    if (!playing || $('tracked').hidden) return;
    carry += (now - last) / 1000 * info.fps * rate();
    last = now;
    const step = Math.floor(carry);
    if (step) {
      carry -= step;
      if (n + step > info.frames) { show(info.frames); setPlaying(false); return; }
      show(n + step);
    }
    requestAnimationFrame(tick);
  }

  async function open(c) {
    clip = c;
    const id = ++loadId;
    $('tracked').hidden = false;
    $('tracked-title').textContent = `Tracked clip · ${c.filename}`;
    setPlaying(false);
    for (const b of ['tracked-play', 'tracked-prev', 'tracked-next', 'tracked-download']) $(b).disabled = true;
    if (info?.id === c.id && blobs) { ready(); return; }
    info = null; blobs = null; shown = 0;
    g.clearRect(0, 0, canvas.width, canvas.height);
    status('Loading the tracked video…', 0);
    try {
      const got = c.overlay ?? await api.getClipOverlay(c.id);   // a demo site's clip brings its own
      if (id !== loadId) return;
      const numbers = Array.from({ length: got.frames }, (_, i) => i + 1);
      const frames = await loadClipFrames(got.frames_url, numbers, f => id === loadId && status('Loading the tracked video…', f));
      if (id !== loadId) return;
      info = { ...got, id: c.id };
      blobs = frames;
      ready();
    } catch (e) { if (id === loadId) status(`Couldn't load the tracked video: ${e.message}`); }
  }
  function ready() {
    canvas.width = info.width; canvas.height = info.height;
    shown = 0;
    $('tracked-scrub').max = info.frames;
    for (const b of ['tracked-play', 'tracked-prev', 'tracked-next']) $(b).disabled = false;
    $('tracked-download').disabled = !canRecord();
    status(canRecord() ? '' : 'This browser can\'t make videos (no WebCodecs). Use a current Chrome, Edge or Safari to download.');
    show(1);
  }
  function close() {
    if (abort) { abort.abort(); return; }           // first Close cancels a download in progress
    setPlaying(false);
    loadId++;                                       // drop a load still in flight
    $('tracked').hidden = true;
  }

  /** Every frame of the tracked video, once each, at the chosen speed: an H.264 MP4 Blob. */
  async function encode(signal) {
    const fps = info.fps * rate();
    const W = even(info.width), H = even(info.height);
    const { Muxer, ArrayBufferTarget } = await import(MUXER_URL);
    const config = await pickCodec(W, H, Math.round(W * H * Math.max(fps, 24) * 0.14), fps);
    // no frameRate for the muxer: it must be a whole number there (58 fps × 0.25 isn't), and without it the
    // track's fine default time base keeps each frame's exact timestamp
    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
    let failed = null;
    const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { failed = e; } });
    encoder.configure(config);
    const out = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const og = out.getContext('2d');
    const keyEvery = Math.max(1, Math.round(fps * 2));
    try {
      for (let k = 1; k <= info.frames; k++) {
        if (signal.aborted) throw new RecordCancelled('cancelled');
        if (failed) throw failed;
        if (blobs.has(k)) {                            // a missing frame keeps the previous picture
          const bmp = await createImageBitmap(blobs.get(k));
          og.drawImage(bmp, 0, 0, W, H);
          bmp.close();
        }
        const frame = new VideoFrame(out, { timestamp: Math.round((k - 1) * 1e6 / fps), duration: Math.round(1e6 / fps) });
        encoder.encode(frame, { keyFrame: (k - 1) % keyEvery === 0 });
        frame.close();
        while (encoder.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 4));
        if (k % 5 === 0) { status(`Encoding frame ${k} of ${info.frames}…`, k / info.frames); await new Promise(r => setTimeout(r, 0)); }
      }
      await encoder.flush();
      if (failed) throw failed;
      muxer.finalize();
      return new Blob([muxer.target.buffer], { type: 'video/mp4' });
    } finally {
      if (encoder.state !== 'closed') encoder.close();
    }
  }

  async function download() {
    if (!info || abort) return;
    setPlaying(false);
    abort = new AbortController();
    $('tracked-download').disabled = true;
    $('tracked-close').textContent = 'Cancel';
    try {
      const blob = await encode(abort.signal);
      const base = clip.filename.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_');
      const r = rate();
      const a = Object.assign(document.createElement('a'), {
        href: URL.createObjectURL(blob), download: `${base}-tracked${r === 1 ? '' : `-${r}x`}.mp4`,
      });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      status(`Saved ${a.download} (${(blob.size / 1e6).toFixed(1)} MB).`);
    } catch (e) {
      status(e instanceof RecordCancelled ? 'Cancelled.' : `Couldn't make the video: ${e.message}`);
    } finally {
      abort = null;
      $('tracked-download').disabled = false;
      $('tracked-close').textContent = 'Close';
    }
  }

  $('tracked-play').addEventListener('click', () => setPlaying(!playing));
  $('tracked-prev').addEventListener('click', () => { setPlaying(false); show(n - 1); });
  $('tracked-next').addEventListener('click', () => { setPlaying(false); show(n + 1); });
  $('tracked-scrub').addEventListener('input', e => { setPlaying(false); show(+e.target.value); });
  $('tracked-download').addEventListener('click', download);
  $('tracked-close').addEventListener('click', close);
  // While it's open it owns the keyboard: the viewer's own shortcuts (Space, arrows, 1-6 ...) drive the 3D
  // replay behind it. Focused controls keep their usual keys.
  addEventListener('keydown', e => {
    if ($('tracked').hidden) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || !info || ['INPUT', 'SELECT', 'BUTTON'].includes(e.target.tagName)) return;
    const act = { ' ': () => setPlaying(!playing), ArrowLeft: () => { setPlaying(false); show(n - 1); },
                  ArrowRight: () => { setPlaying(false); show(n + 1); } }[e.key];
    if (act) { e.preventDefault(); act(); }
  }, true);

  return { open };
}
