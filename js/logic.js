// Pure logic: no DOM, no three.js, so it can be unit-tested with `node --test viewer/tests/`.
// All coordinates are engine coordinates (X lateral, Y down pitch, Z up), in metres.

export const MPH_TO_MS = 0.44704;

/** Parse user-pasted points: JSON array of [x,y,z] / {x,y,z}, {"points": [...]}, or "x, y, z" lines. */
export function parsePoints(text) {
  text = (text ?? '').trim();
  if (!text) throw new Error('Paste some points first.');

  if (text[0] === '[' || text[0] === '{') {
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error(`Invalid JSON: ${e.message}`); }
    if (!Array.isArray(j)) j = j.points;
    if (!Array.isArray(j)) throw new Error('JSON must be an array of points or {"points": [...]}.');
    return j.map((p, i) => {
      const v = Array.isArray(p) ? p.map(Number) : [Number(p?.x), Number(p?.y), Number(p?.z)];
      if (v.length !== 3 || v.some(n => !Number.isFinite(n))) throw new Error(`Point ${i + 1}: expected three numbers.`);
      return v;
    });
  }

  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const nums = line.split(/[\s,;]+/).map(Number);
    if (nums.length !== 3 || nums.some(n => !Number.isFinite(n))) {
      throw new Error(`Line ${i + 1}: expected "x, y, z", got "${line}"`);
    }
    out.push(nums);
  });
  if (!out.length) throw new Error('No points found.');
  return out;
}

/** Cumulative arc length along a polyline. */
export function cumulative(pts) {
  const out = [0];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay, az] = pts[i - 1], [bx, by, bz] = pts[i];
    out.push(out[i - 1] + Math.hypot(bx - ax, by - ay, bz - az));
  }
  return out;
}

/** Fraction (0..1) of the total length reached at fractional index f. */
export function cumFrac(cum, f) {
  const total = cum[cum.length - 1];
  if (!(total > 0) || f <= 0) return 0;
  const i = Math.floor(f);
  if (i >= cum.length - 1) return 1;
  return (cum[i] + (f - i) * (cum[i + 1] - cum[i])) / total;
}

/** Index i and blend u (0..1) such that y lies between path[i] and path[i+1]. Path must be non-decreasing in y. */
export function locate(path, y) {
  const last = path.length - 1;
  if (y <= path[0][1]) return { i: 0, u: 0 };
  if (y >= path[last][1]) return { i: Math.max(0, last - 1), u: 1 };
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (path[m][1] <= y) lo = m; else hi = m;
  }
  const dy = path[hi][1] - path[lo][1];
  return { i: lo, u: dy > 1e-9 ? (y - path[lo][1]) / dy : 0 };
}

/**
 * Playback timing for a result. Progress p in [0,1] is the fraction of the release->stumps distance (time is
 * proportional to y). `duration` is real-time seconds for the whole flight.
 */
export function flightTiming(result, speedFactor = 0.9) {
  const y0 = result.observed[0][1];
  const yEnd = result.predicted[result.predicted.length - 1][1];
  const span = Math.max(yEnd - y0, 1e-6);
  const speed = (result.impact?.details?.speed_mph ?? 75) * MPH_TO_MS * speedFactor;
  return {
    y0, yEnd,
    bounceP: (result.bounce[1] - y0) / span,
    padP: (result.pad[1] - y0) / span,
    duration: span / speed,
  };
}

/** 0 = in flight before bounce, 1 = bounced, 2 = pad impact reached, 3 = finished at the stumps. */
export function stageAt(p, timing) {
  if (p >= 0.999) return 3;
  if (p >= timing.padP) return 2;
  if (p >= timing.bounceP) return 1;
  return 0;
}

export const clamp01 = v => Math.min(1, Math.max(0, v));
export const cm = v => `${(v * 100).toFixed(1)} cm`;
export const mm = v => `${(v * 1000).toFixed(1)} mm`;

// ---------------------------------------------------------------- replay video

/**
 * Timeline of a downloadable replay video. `lead` seconds before release, the flight slowed to `rate`, then `hold`
 * seconds on the verdict. Returns { frames, pAt(k), tFlight0 } for output frame k at `fps`.
 */
export function replayTimeline(timing, { rate, fps = 30, lead = 0.5, hold = 3 }) {
  const flightOut = timing.duration / rate;
  const frames = Math.max(1, Math.ceil((lead + flightOut + hold) * fps));
  const pAt = k => clamp01((k / fps - lead) / flightOut);
  return { frames, fps, lead, flightOut, pAt };
}

/** Seconds each closing shot of a broadcast-cuts video gets once the ball is at the stumps; the last runs to the end. */
export const CLOSING_SHOTS = [['front', 2.5], ['stumps', 2], ['wide', 2]];
export const CLOSING_S = CLOSING_SHOTS.reduce((sum, [, s]) => sum + s, 0);

/**
 * Camera for a broadcast-cuts video: side-on to the pad, end-on to the stumps, then the closing shots.
 * `sinceEnd` = output seconds since the ball reached the stumps (negative before that).
 */
export function broadcastShot(p, sinceEnd, timing) {
  if (sinceEnd < 0) return p < timing.padP ? 'side' : 'end';
  let until = 0;
  for (const [shot, s] of CLOSING_SHOTS) if (sinceEnd < (until += s)) return shot;
  return CLOSING_SHOTS.at(-1)[0];
}

/**
 * Which clip frame (1-based, fractional) to show at output frame k, so the clip and the replay line up at release
 * (first tracked frame), the bounce and the pad. Before release and after the pad the clip runs at `rate` of real
 * time. `track` = { first_frame, bounce_frame, last_frame, fps } (fps = real frames per second of the footage).
 */
export function clipFrameAt(k, tl, timing, track, rate) {
  const { first_frame: f0, bounce_frame: fb, last_frame: fp, fps } = track;
  const t = k / tl.fps - tl.lead;                     // output seconds since release
  const slope = rate * fps;                           // clip frames per output second at this slow-mo
  if (t <= 0) return f0 + t * slope;
  const p = t / tl.flightOut;
  if (p <= timing.bounceP) return f0 + (fb - f0) * (timing.bounceP > 0 ? p / timing.bounceP : 1);
  if (p <= timing.padP) return fb + (fp - fb) * ((p - timing.bounceP) / Math.max(timing.padP - timing.bounceP, 1e-9));
  return fp + (t - timing.padP * tl.flightOut) * slope;
}
