// Downloadable replay video: renders the Hawk-Eye replay frame by frame (so it is smooth however slow the
// computer) and encodes it to MP4 in the browser (WebCodecs + mp4-muxer). Optionally puts the uploaded clip
// beside it, lined up with the replay at release, bounce and pad.
import * as THREE from 'three';
import { replayTimeline, clipFrameAt, broadcastShot, CLOSING_S } from './logic.js';
import { verdictCss, verdictLabel, reviewTones, TONE } from './config.js';
import { toV } from './coords.js';

export const MUXER_URL = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs';
const FPS = 30;
const even = v => Math.max(2, Math.round(v / 2) * 2);

export class RecordCancelled extends Error {}

/** Can this browser encode MP4 at all? */
export const canRecord = () => typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

export async function pickCodec(width, height, bitrate, framerate = FPS) {
  // High, Main, then Baseline profile at level 5.1 (big enough for a side-by-side 1080p frame)
  for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.420033', 'avc1.640028']) {
    const config = { codec, width, height, bitrate, framerate, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* next */ }
  }
  throw new Error('This browser can\'t encode H.264 video. Try a current Chrome, Edge or Safari.');
}

/**
 * The clip's own camera in the viewer's 3D scene: position and orientation from the pitch calibration
 * (world -> camera rotation, OpenCV axes), focal length -> vertical field of view.
 */
export function clipCamera(calibration, batter) {
  const R = calibration.rotation, C = calibration.position_m, [, h] = calibration.image_size;
  const flip = batter === 'left' ? -1 : 1;           // the engine mirrors a left-hander's flight
  const dir = ([x, y, z]) => new THREE.Vector3(flip * x, z, -y);   // engine direction -> three.js
  return {
    position: toV([flip * C[0], C[1], C[2]]),
    forward: dir(R[2]).normalize(),
    up: dir(R[1]).multiplyScalar(-1).normalize(),     // camera y points down the image
    fov: THREE.MathUtils.radToDeg(2 * Math.atan(h / 2 / calibration.focal_px)),
    aspect: calibration.image_size[0] / h,
  };
}

/** Fetch the clip frames the video needs (as JPEG blobs), a few at a time. */
export async function loadClipFrames(url, numbers, onProgress, signal) {
  const blobs = new Map(), todo = [...numbers];
  let done = 0;
  const worker = async () => {
    while (todo.length) {
      const n = todo.shift();
      const r = await fetch(`${url}/${n}.jpg`, { signal });
      if (r.status === 404) { onProgress(++done / numbers.length); continue; }   // past the end: a neighbour is shown
      if (!r.ok) throw new Error(`couldn't load clip frame ${n} (HTTP ${r.status})`);
      blobs.set(n, await r.blob());
      onProgress(++done / numbers.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return blobs;
}

function roundRect(g, x, y, w, h, r, fill) {
  g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = fill; g.fill();
}

/** Broadcast-style overlay on the Hawk-Eye panel: title, slow-mo badge, the three chips, verdict, maps. */
function drawOverlay(g, x0, w, h, { result, stageNo, rate, maps, rough }) {
  const k = h / 720;                                   // design at 720p, scale to the output
  const font = (wt, px) => `${wt} ${Math.round(px * k)}px -apple-system, Inter, "Segoe UI", sans-serif`;
  g.textBaseline = 'middle';

  roundRect(g, x0 + 20 * k, 20 * k, 230 * k, 44 * k, 10 * k, 'rgba(8,14,28,.78)');
  g.fillStyle = '#fff'; g.font = font(800, 20); g.textAlign = 'left';
  g.fillText('REPLAY', x0 + 36 * k, 42 * k);
  g.fillStyle = '#7fb6ff'; g.font = font(700, 14);
  g.fillText(rate < 1 ? `SLOW-MO ${rate}×` : 'REAL TIME', x0 + 150 * k, 42 * k);
  if (rough) {
    roundRect(g, x0 + 20 * k, 72 * k, 230 * k, 30 * k, 8 * k, 'rgba(255,167,38,.9)');
    g.fillStyle = '#1a1000'; g.font = font(800, 13);
    g.fillText('ROUGH VERDICT · barely tracked', x0 + 32 * k, 87 * k);
  }

  // chips along the bottom, revealed as the replay reaches them
  const sum = result.summary;
  if (sum) {
    const tones = reviewTones(sum, result.impact.verdict);
    const chips = [
      ['PITCHING', sum.pitching.zone, 1, tones.pitching],
      ['IMPACT', sum.impact.zone, 2, tones.impact],
      ['WICKETS', sum.wickets.status, 3, tones.wickets],
    ].filter(c => stageNo >= c[2]);
    const cw = 200 * k, ch = 62 * k, gap = 14 * k;
    const total = 3 * cw + 2 * gap;
    chips.forEach(([key, val, , tone], i) => {
      const x = x0 + (w - total) / 2 + i * (cw + gap), y = h - ch - 24 * k;
      roundRect(g, x, y, cw, ch, 10 * k, TONE[tone].css);
      g.textAlign = 'center';
      g.fillStyle = TONE[tone].ink;
      g.globalAlpha = 0.75; g.font = font(700, 12); g.fillText(key, x + cw / 2, y + 18 * k); g.globalAlpha = 1;
      g.font = font(800, 20); g.fillText(val, x + cw / 2, y + 41 * k);
    });
  }

  if (stageNo >= 3) {
    // verdict and the two maps, once the ball reaches the stumps
    const label = verdictLabel(result.impact.verdict) + (rough ? ' ?' : '');
    g.font = font(900, 46);
    const vw = g.measureText(label).width + 56 * k;
    roundRect(g, x0 + (w - vw) / 2, 22 * k, vw, 70 * k, 14 * k, 'rgba(8,14,28,.85)');
    g.fillStyle = verdictCss(result.impact.verdict); g.textAlign = 'center';
    g.fillText(label, x0 + w / 2, 58 * k);

    // the maps take at most ~40% of the panel's width; a narrow (square or portrait) panel shows only the
    // wicket view, so they never cover the ball
    const narrow = w / h < 1.3;
    const shown = narrow ? maps.filter(c => c.id === 'wicketview') : maps;
    const scale = Math.min(300 * k, h - 140 * k, narrow ? (0.3 * w) / 0.62 : (0.4 * w - 48 * k) / 1.12);
    let mx = x0 + w - 20 * k;
    for (const c of shown) {
      const mh = scale * (c.id === 'pitchmap' ? 1 : 0.62);
      const mw = mh * (c.width / c.height);
      mx -= mw + 16 * k;
      roundRect(g, mx - 8 * k, 110 * k, mw + 16 * k, mh + 16 * k, 10 * k, 'rgba(8,14,28,.8)');
      g.drawImage(c, mx, 118 * k, mw, mh);
    }
  }
}

/**
 * Render and encode the replay. Returns an MP4 Blob.
 * opts: { stage, flight, cams, graphics, result, timing, layout: 'hawkeye'|'side', camera: 'broadcast'|'clip'|'current',
 *         rate, height, clip (the clip job, for side-by-side or the clip camera), onProgress(fraction, text), signal,
 *         preview (optional canvas: shows the video as it's made) }
 */
export async function recordReplay(opts) {
  const { stage, flight, cams, graphics, result, timing, layout, camera, rate, clip, onProgress, signal, preview } = opts;
  const H = even(opts.height || 720);
  const track = result.tracking;
  const sideBySide = layout === 'side';
  if ((sideBySide || camera === 'clip') && !(clip && track?.frames_url && track.first_frame != null)) {
    throw new Error('Load an analysed clip first (re-run older clips once so their timing is saved).');
  }
  if (camera === 'clip' && !track.calibration?.rotation) throw new Error('Re-run this clip once so its camera is saved.');

  const clipAspect = track?.calibration?.image_size ? track.calibration.image_size[0] / track.calibration.image_size[1] : 16 / 9;
  const heW = even(camera === 'clip' ? H * clipAspect : H * 16 / 9);
  const clipW = sideBySide ? even(H * clipAspect) : 0;
  const W = clipW + heW;
  const check = () => { if (signal?.aborted) throw new RecordCancelled('cancelled'); };

  const tl = replayTimeline(timing, { rate, fps: FPS, lead: sideBySide ? 1.5 : 0.5, hold: camera === 'broadcast' ? CLOSING_S : 4 });

  // ---- clip frames (fetched first, so encoding never waits on the network)
  let clipFrameOf = null, blobs = null, nearest = n => n;
  if (sideBySide) {
    const sync = { first_frame: track.first_frame, bounce_frame: track.bounce_frame, last_frame: track.last_frame, fps: track.fps };
    const maxFrame = track.video_frames || Infinity;
    clipFrameOf = k => Math.min(maxFrame, Math.max(1, Math.round(clipFrameAt(k, tl, timing, sync, rate))));
    const needed = [...new Set(Array.from({ length: tl.frames }, (_, k) => clipFrameOf(k)))];
    onProgress(0, 'Loading the clip…');
    blobs = await loadClipFrames(track.frames_url, needed, f => onProgress(0.25 * f, 'Loading the clip…'), signal);
    const have = [...blobs.keys()].sort((a, b) => a - b);
    if (!have.length) throw new Error('the server has none of this clip\'s frames; open the clip again');
    // a frame the server didn't have: show the closest one it did
    nearest = n => blobs.has(n) ? n : have.reduce((best, m) => Math.abs(m - n) < Math.abs(best - n) ? m : best, have[0]);
  }
  check();

  const { Muxer, ArrayBufferTarget } = await import(MUXER_URL);
  const config = await pickCodec(W, H, Math.round(W * H * FPS * 0.14));
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: FPS }, fastStart: 'in-memory' });
  let encodeError = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { encodeError = e; } });
  encoder.configure(config);

  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const g = out.getContext('2d');
  const maps = [document.getElementById('wicketview'), document.getElementById('pitchmap')];

  // ---- take over the 3D view
  const cam3 = stage.camera, saved = { pos: cam3.position.clone(), target: stage.controls.target.clone(), up: cam3.up.clone(), zoom: cam3.zoom };
  const fixed = camera === 'clip' ? clipCamera(track.calibration, track.batter) : null;
  stage.beginCapture(heW, H, fixed?.fov);
  const wasCam = cams.active;
  try {
    if (camera === 'broadcast') cams.go('side', { snap: true });
    let lastFrameNo = null, lastBitmap = null;
    for (let k = 0; k < tl.frames; k++) {
      check();
      if (encodeError) throw encodeError;
      const p = tl.pAt(k);
      const stageNo = flight.apply(p);
      graphics.update(stageNo);
      if (camera === 'broadcast') {
        const shot = broadcastShot(p, k / FPS - (tl.lead + tl.flightOut), timing);
        // a hard cut to end-on (pad to stumps is too short to glide there), which then pushes in to the front-on shot
        cams.go(shot, { snap: shot === 'end' && cams.active !== 'end' });
        cams.tick(1 / FPS);
        stage.controls.update();
      }
      if (fixed) {
        cam3.position.copy(fixed.position);
        cam3.up.copy(fixed.up);
        cam3.lookAt(fixed.position.clone().add(fixed.forward));
      }
      // decode the clip frame BEFORE rendering: the 3D canvas must be copied in the same task it was drawn in,
      // or the browser may clear it in between (a black frame in the video)
      if (sideBySide) {
        const n = nearest(clipFrameOf(k));
        if (n !== lastFrameNo) {
          lastBitmap?.close();
          lastBitmap = await createImageBitmap(blobs.get(n));
          lastFrameNo = n;
        }
      }
      stage.render();

      g.fillStyle = '#070c18'; g.fillRect(0, 0, W, H);
      if (sideBySide) {
        g.drawImage(lastBitmap, 0, 0, clipW, H);
        roundRect(g, 20 * H / 720, 20 * H / 720, 90 * H / 720, 36 * H / 720, 8 * H / 720, 'rgba(8,14,28,.78)');
        g.fillStyle = '#fff'; g.font = `800 ${Math.round(16 * H / 720)}px -apple-system, Inter, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('CLIP', 65 * H / 720, 38 * H / 720);
        g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(clipW - 1, 0, 2, H);
      }
      g.drawImage(stage.renderer.domElement, clipW, 0, heW, H);
      drawOverlay(g, clipW, heW, H, { result, stageNo, rate, maps, rough: !!track?.rough });

      const frame = new VideoFrame(out, { timestamp: Math.round(k * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      encoder.encode(frame, { keyFrame: k % (FPS * 2) === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 4));
      if (preview && k % 2 === 0) {
        if (preview.width !== Math.round(preview.height * W / H)) preview.width = Math.round(preview.height * W / H);
        preview.getContext('2d').drawImage(out, 0, 0, preview.width, preview.height);
      }
      if (k % 5 === 0) {
        onProgress((sideBySide ? 0.25 : 0) + (sideBySide ? 0.73 : 0.98) * (k / tl.frames), `Rendering frame ${k + 1} of ${tl.frames}…`);
        await new Promise(r => setTimeout(r, 0));   // keep the page responsive (and the cancel button clickable)
      }
    }
    lastBitmap?.close();
    onProgress(0.99, 'Finishing the MP4…');
    await encoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();
    return new Blob([muxer.target.buffer], { type: 'video/mp4' });
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    cam3.zoom = saved.zoom;                              // endCapture() applies it
    stage.endCapture();
    cam3.position.copy(saved.pos); cam3.up.copy(saved.up); stage.controls.target.copy(saved.target);
    if (wasCam) cams.go(wasCam, { snap: true }); else stage.controls.update();
  }
}
