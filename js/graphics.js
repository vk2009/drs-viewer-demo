import { verdictCss, verdictLabel, reviewTones, OBSERVED_HEX } from './config.js';
import { cm } from './logic.js';

const $ = id => document.getElementById(id);
const OBSERVED_CSS = '#' + OBSERVED_HEX.toString(16);

let cur = null;       // current result
let token = 0;        // bumps on every new result so canvases redraw
let lastKey = '';

export function setResult(result) {
  cur = result;
  token++;
  lastKey = '';
  renderStats(result);
}

/** Refresh chips and canvases for the given stage (0 flight, 1 bounced, 2 pad, 3 finished). No-op if unchanged. */
export function update(stage) {
  if (!cur) return;
  const key = `${token}:${stage}`;
  if (key === lastKey) return;
  lastKey = key;
  updateChips(stage);
  drawPitchMap(stage);
  drawWicketView(stage);
}

// ---------------------------------------------------------------- stats + verdict

const MODEL_LABEL = {
  'drag+swing':         'Optimized (drag+swing)',
  'velocity-only':      'Optimized (velocity)',
  'kinematic-fallback': 'Kinematic (few points)',
};

function renderStats(r) {
  const i = r.impact, s = r.summary, d = i.details;
  const rows = [
    ['Speed', `${d.speed_mph} mph`],
    ['Length', s ? `${titleCase(s.pitching.length)} · ${s.pitching.distance_from_stumps.toFixed(1)} m` : `${d.bounce_y_m} m`],
    ['Pad impact', `${d.pad_y_m} m down pitch`],
    ['Model', MODEL_LABEL[d.flight_model] ?? d.flight_model],
    ['At stumps x', `${cm(i.x)} ${sideOf(i.x)}`],
    ['At stumps z', cm(i.z)],
    ['Tolerance', `±${(i.x_error * 1000).toFixed(1)} / ±${(i.z_error * 1000).toFixed(1)} mm`],
    ['Fit accuracy', d.flight_fit_rmse_mm != null ? `${d.flight_fit_rmse_mm} mm` : '—'],
  ];
  if (Math.abs(d.swing_a_ms2) > 0.5) rows.push(['Swing', `${d.swing_a_ms2.toFixed(2)} m/s²${d.swing_a_ms2 < 0 ? ' (leg)' : ' (off)'}`]);
  if (i.clipping_x || i.clipping_z) rows.push(['Clipping', [i.clipping_x && `${i.clipping_x} stump`, i.clipping_z].filter(Boolean).join(', ')]);
  const rough = r.tracking?.rough;                     // 1-2 sightings after the bounce: physics filled in the rest
  if (rough) rows.unshift(['Confidence', `<span class="rough">ROUGH · ${r.tracking.frames_after_bounce} seen after bounce</span>`]);
  $('stats').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  $('verdict').textContent = verdictLabel(i.verdict) + (rough ? ' ?' : '');
  $('verdict').title = rough ? 'Rough verdict: the ball was barely tracked after it bounced' : '';
  $('verdict').style.color = verdictCss(i.verdict);
}

const sideOf = x => (Math.abs(x) < 0.005 ? '' : x > 0 ? 'off' : 'leg');
const titleCase = t => t.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());

// ---------------------------------------------------------------- chips

const CHIPS = [
  { id: 'chip-pitching', need: 1, read: (s, t) => [s.pitching.zone, t.pitching] },
  { id: 'chip-impact',   need: 2, read: (s, t) => [s.impact.zone,   t.impact] },
  { id: 'chip-wickets',  need: 3, read: (s, t) => [s.wickets.status, t.wickets] },
];

function updateChips(stage) {
  const s = cur.summary;
  for (const c of CHIPS) {
    const el = $(c.id);
    if (!s) { el.classList.remove('show'); continue; }
    const [text, tone] = c.read(s, reviewTones(s, cur.impact.verdict));
    el.querySelector('.v').textContent = text;
    el.dataset.tone = tone;
    el.classList.toggle('show', stage >= c.need);
  }
  $('verdict').classList.toggle('show', stage >= 3);
}

// ---------------------------------------------------------------- canvases

function prepare(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = +canvas.dataset.w, h = +canvas.dataset.h;
  if (canvas.width !== w * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

const ZONES = [['YORKER', 0, 2], ['FULL', 2, 4], ['GOOD', 4, 6], ['B.O.L.', 6, 8], ['SHORT', 8, Infinity]];

function drawPitchMap(stage) {
  const { g, w, h } = prepare($('pitchmap'));
  const r = cur, L = r.geometry.pitch_length;
  const top = 26, bottom = h - 20, sl = 30, sr = w - 30, cx = w / 2;
  const X = x => cx + (x / 1.525) * ((sr - sl) / 2);
  const Y = y => bottom - (y / L) * (bottom - top);        // batter's end at the top, ball travels upward

  // length zones, measured from the batter's stumps at the top
  ZONES.forEach(([name, a, b], i) => {
    const y1 = Y(L - a), y2 = Y(Math.max(0, L - Math.min(b, L)));   // y1 = edge nearer the batter (top)
    g.fillStyle = i % 2 ? 'rgba(201,178,124,.20)' : 'rgba(201,178,124,.32)';
    g.fillRect(sl, y1, sr - sl, y2 - y1);
    g.fillStyle = 'rgba(255,255,255,.5)';
    g.font = '600 8px -apple-system, Inter, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name, cx, (y1 + y2) / 2);
  });
  g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
  g.strokeRect(sl + 0.5, top + 0.5, sr - sl - 1, bottom - top - 1);

  // stumps (batter's end at the top, bowler's at the bottom)
  g.fillStyle = '#f1e6c8';
  for (const sx of r.geometry.stump_x) {
    g.fillRect(X(sx) - 1.5, top - 5, 3, 5);      // batter's stumps
    g.fillRect(X(sx) - 1.5, bottom, 3, 5);       // bowler's stumps
  }
  g.fillStyle = 'rgba(255,255,255,.55)'; g.font = '600 9px -apple-system, Inter, sans-serif'; g.textBaseline = 'alphabetic';
  g.textAlign = 'left';  g.fillText('LEG', 4, 12);
  g.textAlign = 'right'; g.fillText('OFF', w - 4, 12);
  g.textAlign = 'center'; g.fillStyle = 'rgba(255,255,255,.4)';
  g.fillText('BATTER', cx, 12); g.fillText('BOWLER', cx, h - 4);

  // ball path: revealed stage by stage
  const line = (pts, color, dash = []) => {
    if (pts.length < 2) return;
    g.strokeStyle = color; g.lineWidth = 1.6; g.setLineDash(dash);
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke();
    g.setLineDash([]);
  };
  if (stage >= 1) line(r.observed.filter(p => p[1] <= (stage >= 2 ? r.pad[1] : r.bounce[1]) + 1e-9), OBSERVED_CSS);
  if (stage >= 3) line(r.predicted, verdictCss(r.impact.verdict), [3, 2]);

  const dot = (x, y, rad, fill, stroke) => {
    g.beginPath(); g.arc(X(x), Y(y), rad, 0, Math.PI * 2);
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
  };
  if (stage >= 1) dot(r.bounce[0], r.bounce[1], 4.5, '#ffd54a', '#0b1220');
  if (stage >= 2) dot(r.pad[0], r.pad[1], 4, '#ffffff', '#0b1220');
  if (stage >= 3) dot(r.impact.x, r.geometry.pitch_length, 4, verdictCss(r.impact.verdict), '#0b1220');
}

function drawWicketView(stage) {
  const { g, w, h } = prepare($('wicketview'));
  const r = cur, geo = r.geometry, i = r.impact;
  const ballR = geo.ball_radius;
  const xHalf = 0.45, zMax = Math.max(0.95, i.z + 0.16);
  const s = Math.min(w / (2 * xHalf), (h - 22) / (zMax + 0.04));   // px per metre, uniform
  const gy = h - 12;                                               // ground line
  const X = x => w / 2 + x * s, Z = z => gy - z * s;

  g.fillStyle = 'rgba(201,178,124,.28)'; g.fillRect(0, gy, w, h - gy);
  g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.moveTo(0, gy + 0.5); g.lineTo(w, gy + 0.5); g.stroke();

  // hit zone: stump width + ball radius, up to the bails (what the engine treats as "hitting")
  const zx0 = geo.stump_x[0] - ballR, zx1 = geo.stump_x[2] + ballR;
  g.strokeStyle = 'rgba(255,255,255,.4)'; g.setLineDash([3, 3]); g.lineWidth = 1;
  g.strokeRect(X(zx0), Z(geo.bail_top_z), (zx1 - zx0) * s, geo.bail_top_z * s);
  g.setLineDash([]);

  g.fillStyle = '#f1e6c8';
  for (const sx of geo.stump_x) g.fillRect(X(sx) - 0.0175 * s, Z(geo.stump_top_z), 0.035 * s, geo.stump_top_z * s);
  for (const cxm of [(geo.stump_x[0] + geo.stump_x[1]) / 2, (geo.stump_x[1] + geo.stump_x[2]) / 2]) g.fillRect(X(cxm) - 0.0575 * s, Z(geo.stump_top_z) - 3, 0.115 * s, 3);

  g.font = '600 9px -apple-system, Inter, sans-serif'; g.fillStyle = 'rgba(255,255,255,.55)';
  g.textAlign = 'left'; g.fillText('LEG', 4, 12);
  g.textAlign = 'right'; g.fillText('OFF', w - 4, 12);

  if (stage < 3) return;
  const color = verdictCss(i.verdict);
  const px = X(i.x), pz = Z(i.z), pr = Math.max(ballR * s, 3);
  // tolerance box, drawn at least 3 px so it stays visible at millimetre scale
  const ex = Math.max(i.x_error * s, 3), ez = Math.max(i.z_error * s, 3);
  g.strokeStyle = '#fff'; g.lineWidth = 1; g.setLineDash([2, 2]);
  g.strokeRect(px - ex, pz - ez, ex * 2, ez * 2); g.setLineDash([]);
  g.globalAlpha = 0.85; g.fillStyle = color;
  g.beginPath(); g.arc(px, pz, pr, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
  g.strokeStyle = '#0b1220'; g.lineWidth = 1.5; g.stroke();
}
