import { createStage } from './scene.js';
import { createFlight } from './flight.js';
import { createCameras, CAMERA_NAMES } from './cameras.js';
import * as graphics from './graphics.js';
import * as api from './api.js';
import { initClipUpload, padNote } from './clip.js';
import { recordReplay, canRecord, RecordCancelled } from './recorder.js';
import { pitchLength } from './coords.js';
import { parsePoints } from './logic.js';
import { $, prefs, setStatus, showError, setPressed, bindKeys } from './ui.js';
import { verdictLabel } from './config.js';

// ---------------------------------------------------------------- setup
let stage;
try {
  stage = createStage($('stage'));
} catch (e) {
  $('nogl').hidden = false;
  throw e;
}
const flight = createFlight(stage.scene);
const cams = createCameras({ camera: stage.camera, controls: stage.controls, getBall: () => flight.ball });

const saved = prefs.load();
const state = { p: 0, playing: false, live: false, auto: saved.auto ?? true, result: null, timing: null,
                clip: null, recording: false };
let builtLength = null;
let liveConn = null;

// ---------------------------------------------------------------- data -> scene
function setResult(result, { live = false, clip = null } = {}) {
  if (!stage.hasWorld || builtLength !== result.geometry.pitch_length) {
    stage.buildWorld(result.geometry);
    builtLength = result.geometry.pitch_length;
  }
  state.timing = flight.set(result, { live });
  state.result = result;
  state.clip = clip;                               // the uploaded clip this result came from, if any
  state.live = live;
  graphics.setResult(result);

  $('mark-bounce').style.left = `${state.timing.bounceP * 100}%`;
  $('mark-pad').style.left = `${state.timing.padP * 100}%`;
  $('scrub').disabled = live;

  if (live) { state.p = state.timing.padP; state.playing = false; }
  else { state.p = 0; state.playing = true; }
  syncPlayUI();
  refresh();
}

function refresh() {
  const stageNo = flight.apply(state.p);
  graphics.update(stageNo);
  $('scrub').value = Math.round(state.p * 1000);
}

function syncPlayUI() {
  $('play').textContent = state.live ? '● Live' : state.playing ? '❚❚ Pause' : '▶ Replay';
  const rate = +$('rate').value;
  const badge = $('badge');
  badge.textContent = state.live ? 'LIVE TRACKING' : `SLOW-MO ${rate}×`;
  badge.classList.toggle('show', state.live || (state.playing && rate < 1));
}

// ---------------------------------------------------------------- playback controls
function togglePlay() {
  if (state.live || !state.result) return;
  if (state.p >= 0.999) state.p = 0;
  state.playing = !state.playing;
  syncPlayUI();
}
function replay() {
  if (state.live || !state.result) return;
  state.p = 0; state.playing = true;
  syncPlayUI(); refresh();
}
function step(dir) {
  if (state.live || !state.result) return;
  state.playing = false;
  state.p = Math.min(1, Math.max(0, state.p + dir / 120));
  syncPlayUI(); refresh();
}

$('play').addEventListener('click', togglePlay);
$('scrub').addEventListener('input', e => {
  state.playing = false;
  state.p = e.target.value / 1000;
  syncPlayUI(); refresh();
});
$('rate').addEventListener('change', () => { prefs.save({ rate: $('rate').value }); syncPlayUI(); });
if (saved.rate && [...$('rate').options].some(o => o.value === saved.rate)) $('rate').value = saved.rate;

// ---------------------------------------------------------------- cameras
function setAuto(on) {
  state.auto = on;
  $('auto').checked = on;
  prefs.save({ auto: on });
}
cams.onChange(name => document.querySelectorAll('[data-cam]').forEach(b => b.classList.toggle('on', b.dataset.cam === name)));
document.querySelectorAll('[data-cam]').forEach(b => b.addEventListener('click', () => { setAuto(false); cams.go(b.dataset.cam); }));
$('auto').addEventListener('change', e => setAuto(e.target.checked));
$('auto').checked = state.auto;

// ---------------------------------------------------------------- toolbar
function setGlow(on) {
  const actual = stage.setGlow(on);
  setPressed('btn-glow', actual);
  prefs.save({ glow: actual });
}
$('btn-glow').addEventListener('click', () => setGlow(!stage.glow));
if (!stage.glowAvailable) { $('btn-glow').disabled = true; setPressed('btn-glow', false); }
else setGlow(saved.glow ?? true);

function setDrawer(open) {
  $('drawer').hidden = !open;
  $('maps').style.visibility = open ? 'hidden' : '';
  setPressed('btn-test', open);
  prefs.save({ drawer: open });
}
$('btn-test').addEventListener('click', () => setDrawer($('drawer').hidden));
$('drawer-close').addEventListener('click', () => setDrawer(false));

const togglePresent = () => document.body.classList.toggle('present');
$('btn-present').addEventListener('click', togglePresent);
const setHelp = open => { $('help').hidden = !open; };
$('btn-help').addEventListener('click', () => setHelp(true));
$('help-close').addEventListener('click', () => setHelp(false));
$('help').addEventListener('click', e => { if (e.target === $('help')) setHelp(false); });

bindKeys({
  ' ': togglePlay, r: replay, ArrowLeft: () => step(-1), ArrowRight: () => step(1),
  a: () => setAuto(!state.auto), g: () => setGlow(!stage.glow), t: () => setDrawer($('drawer').hidden),
  p: togglePresent, '?': () => setHelp($('help').hidden), v: () => openVideo(),
  Escape: () => { document.body.classList.remove('present'); setHelp(false); if (!state.recording) $('video').hidden = true; },
  ...Object.fromEntries(CAMERA_NAMES.map((n, i) => [String(i + 1), () => { setAuto(false); cams.go(n); }])),
});

// ---------------------------------------------------------------- test drawer
let presets = {};
let demoClips = {};
let serverAvailable = false;   // false = static hosting (e.g. GitHub Pages): presets are precomputed
const fmtPoints = pts => pts.map(p => p.join(', ')).join('\n');

async function analyzeTyped() {
  showError('');
  let points;
  try { points = parsePoints($('pts').value); } catch (e) { showError(e.message); return; }
  try {
    const result = await api.analyze({ points, speed_mph: +$('speed').value, x_error: +$('xerr').value, z_error: +$('zerr').value });
    stopLive();
    setResult(result);
    setStatus(`api/analyze · ${result.observed.length + result.predicted.length} path pts · engine ${result.compute_ms} ms`);
  } catch (e) { showError(e.message); }
}
$('analyze').addEventListener('click', analyzeTyped);

async function readFile(id, parse) {
  const f = $(id).files[0];
  if (!f) return undefined;
  const text = await f.text();
  if (!parse) return text;
  try { return JSON.parse(text); } catch { throw new Error(`${f.name} is not valid JSON`); }
}

async function analyzePlayViz() {
  showError('');
  try {
    const [cam0, cam1, impacts, calibration] = await Promise.all([
      readFile('trk0'), readFile('trk1'), readFile('trk-imp', true), readFile('trk-cal', true)]);
    if (!cam0 && !cam1) { showError('Pick a PlayViz track CSV first.'); return; }
    const tracks = [['cam0', cam0], ['cam1', cam1]].filter(([, csv]) => csv).map(([camera_id, csv]) => ({ camera_id, csv }));
    const fps = +$('trk-fps').value || undefined;
    const body = { tracks, impacts, calibration, fps, x_error: +$('xerr').value, z_error: +$('zerr').value };
    if (!fps) body.speed_mph = +$('speed').value;
    const result = await api.analyzeTrack(body);
    const t = result.tracking;
    stopLive();
    setResult(result);
    $('pts').value = fmtPoints(result.input);
    $('speed').value = t.speed_mph;
    setStatus(`api/analyze-track · ${t.used}/${t.reconstructed} 3D pts (${Object.entries(t.methods).map(([k, n]) => `${n} ${k}`).join(', ')})` +
              ` · bounce: ${t.bounce_source.replace('_', ' ')} · ${t.speed_mph} mph (${t.speed_source.replaceAll('_', ' ')})`);
  } catch (e) { showError(e.message); }
}
$('analyze-track').addEventListener('click', analyzePlayViz);

function showClip(result, clip) {
  const t = result.tracking;
  stopLive();
  setResult(result, { clip });
  $('pts').value = fmtPoints(result.input);
  $('speed').value = Math.round(t.speed_mph);
  setStatus(`${t.rough ? 'ROUGH VERDICT (ball barely tracked after the bounce) · ' : ''}clip "${clip.filename}" · ` +
            `PlayViz + pitch calibration · ${t.used} 3D pts · bounce: ${t.bounce_source.replaceAll('_', ' ')}${padNote(t)} · ${t.speed_mph} mph`);
}
const clipPanel = initClipUpload({ onError: showError, onResult: showClip });
$('pts').addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') analyzeTyped(); });
$('demo-tracked').addEventListener('click', () => { const c = demoClips[$('preset').value]; if (c) clipPanel.watchTracked(c); });
$('preset').addEventListener('change', e => {
  const c = demoClips[e.target.value];             // a real clip bundled with the demo site
  $('demo-clip').hidden = !c;
  if (c) {
    showClip(c.result, c);
    $('demo-clip-note').textContent = ['A real match clip, uploaded to the full app and tracked there. "Download video" can put it side by side with the replay.',
      ...(c.result.tracking.warnings ?? []).map(w => `⚠ ${w}`)].join(' ');
    return;
  }
  const p = presets[e.target.value];
  if (!p) return;
  if (!serverAvailable) {                        // static hosting: show the precomputed analysis
    setResult({ ...p.result, input: p.points });
    setStatus(`static · precomputed preset "${e.target.value}"`);
    return;
  }
  $('pts').value = fmtPoints(p.points);
  $('speed').value = p.speed_mph;
  analyzeTyped();
});

function enterStaticMode() {
  $('custom').hidden = true;
  $('static-note').hidden = false;
  $('live').hidden = true;
  $('btn-test').textContent = 'Presets';
  $('btn-test').title = 'Pick a preset delivery (T)';
  document.querySelector('#drawer .drawer-head strong').textContent = 'Preset deliveries';
}

async function initPresets() {
  try {
    ({ presets, serverAvailable } = await api.loadPresets());
  } catch {
    $('btn-test').hidden = true;                 // neither the API nor presets.json: nothing to offer
    $('live').hidden = true;
    return;
  }
  if (!serverAvailable) demoClips = await api.loadDemoClips();
  $('preset').innerHTML = '<option value="">Load a preset delivery…</option>' +
    Object.entries(demoClips).map(([k, c]) => `<option value="${k}">Real clip: ${c.filename.replace(/[<>&"]/g, '')} → ${verdictLabel(c.result.impact.verdict)}</option>`).join('') +
    Object.entries(presets).map(([k, p]) => `<option value="${k}">${p.label} → ${p.expected}</option>`).join('');
  if (serverAvailable) $('pts').value = fmtPoints(Object.values(presets)[0].points);
  else enterStaticMode();
  if (saved.drawer) setDrawer(true);
}

// ---------------------------------------------------------------- drag & drop
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('show'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('show'); });
addEventListener('drop', async e => {
  e.preventDefault();
  $('drop').classList.remove('show');
  const f = e.dataTransfer.files[0];
  if (!f) return;
  try {
    const r = JSON.parse(await f.text());
    if (!r.observed || !r.predicted || !r.geometry || !r.impact) throw new Error('not a DRS result (needs observed, predicted, geometry, impact)');
    stopLive();
    setResult(r);
    setStatus(`file · ${f.name}`);
  } catch (err) { setStatus(`bad file: ${err.message}`); }
});

// ---------------------------------------------------------------- replay video
let videoAbort = null;
const videoLayout = () => document.querySelector('input[name="video-layout"]:checked').value;

function syncVideoForm() {
  const t = state.result?.tracking, hasClip = !!(state.clip && t?.frames_url && t.first_frame != null);
  const hasCam = !!t?.calibration?.rotation;
  $('video-side').disabled = !hasClip;
  if (!hasClip && videoLayout() === 'side') document.querySelector('input[name="video-layout"][value="hawkeye"]').checked = true;
  $('video-camera').querySelector('[value="clip"]').disabled = !hasCam;
  if (!hasCam && $('video-camera').value === 'clip') $('video-camera').value = 'broadcast';
  const notes = [];
  if (!canRecord()) notes.push('This browser can\'t make videos (no WebCodecs). Use a current Chrome, Edge or Safari.');
  if (!hasClip) notes.push(!state.clip ? (serverAvailable ? 'Side by side: upload and analyse a clip first, or open a previous one.' : 'Side by side: pick a real clip in Presets first.')
    : state.clip.video_note ? `Side by side isn't available for this clip: ${state.clip.video_note.replace(/\.$/, '')}.`
    : 'Side by side: open this clip again (Open a previous clip) to update its saved analysis.');
  if ($('video-camera').value === 'clip' && t?.batter === 'left') notes.push('Left-handed batter: the 3D replay is the mirror image of the clip.');
  $('video-note').textContent = notes.join('\n');
  $('video-go').disabled = !canRecord() || !state.result || state.live;
}
function openVideo() {
  if (!state.result) return;
  $('video').hidden = false;
  if (!state.recording) { $('video-preview').hidden = true; $('video-progress').hidden = true; $('video-status').textContent = ''; }
  $('video-rate').value = $('rate').value;
  syncVideoForm();
}
$('btn-video').addEventListener('click', openVideo);
document.querySelectorAll('input[name="video-layout"]').forEach(r => r.addEventListener('change', syncVideoForm));
$('video-camera').addEventListener('change', syncVideoForm);
$('video-close').addEventListener('click', () => { if (videoAbort) videoAbort.abort(); else $('video').hidden = true; });

$('video-go').addEventListener('click', async () => {
  if (state.recording || !state.result) return;
  const layout = videoLayout(), camera = $('video-camera').value, rate = +$('video-rate').value;
  const status = (f, text) => { $('video-progress').hidden = false; $('video-progress').value = f; $('video-status').textContent = text; };
  videoAbort = new AbortController();
  state.recording = true; state.playing = false; syncPlayUI();
  $('video').classList.add('recording');
  $('video-preview').hidden = false;
  $('video-go').disabled = true;
  $('video-close').textContent = 'Cancel';
  try {
    if (camera === 'current') cams.release();              // keep the view exactly as it is on screen
    const blob = await recordReplay({
      stage, flight, cams, graphics, result: state.result, timing: state.timing, layout, camera, rate,
      height: +$('video-height').value, clip: state.clip, signal: videoAbort.signal, onProgress: status,
      preview: $('video-preview'),
    });
    const verdict = verdictLabel(state.result.impact.verdict).toLowerCase().replace(/[^a-z]+/g, '-');
    const base = state.clip ? state.clip.filename.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_') + '-' : '';
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob), download: `${base}hawkeye-${verdict}${layout === 'side' ? '-side-by-side' : ''}.mp4`,
    });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    status(1, `Saved ${a.download} (${(blob.size / 1e6).toFixed(1)} MB).`);
  } catch (e) {
    $('video-progress').hidden = true;
    $('video-preview').hidden = true;
    $('video-status').textContent = e instanceof RecordCancelled || e.name === 'AbortError' ? 'Cancelled.' : `Couldn't make the video: ${e.message}`;
  } finally {
    state.recording = false;
    videoAbort = null;
    $('video').classList.remove('recording');
    $('video-close').textContent = 'Close';
    syncVideoForm();
    refresh();
  }
});

// ---------------------------------------------------------------- live demo
function stopLive() {
  liveConn?.close();
  liveConn = null;
  $('live').classList.remove('on');
}

$('live').addEventListener('click', () => {
  if (liveConn) { stopLive(); return; }
  const src = state.result;
  if (!src?.input) { setStatus('live demo needs a result that includes its raw "input" points'); return; }
  const points = src.input, speed = src.impact.details.speed_mph;
  setAuto(false);
  cams.go('wide');
  liveConn = api.openLive({
    points, speed,
    onOpen: () => $('live').classList.add('on'),
    onTracking: m => setStatus(`live · ${m.n} pts · waiting for the bounce`),
    onResult: (m, rtt) => {
      setResult({ ...m.result, input: points }, { live: true });
      setStatus(`live · ${m.n} pts · engine ${m.compute_ms} ms · round trip ${rtt?.toFixed(1) ?? '?'} ms`);
    },
    onError: msg => setStatus(msg),
    onClose: () => {
      liveConn = null; $('live').classList.remove('on');
      if (state.live) {                                                // hand back a normal replayable result
        state.live = false;
        setResult(state.result);
        setStatus('live demo ended');
      }
    },
  });
});

// ---------------------------------------------------------------- loop
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (state.recording) { requestAnimationFrame(frame); return; }   // the recorder drives the scene meanwhile
  if (state.playing && state.result) {
    state.p = Math.min(1, state.p + (dt * +$('rate').value) / state.timing.duration);
    if (state.p >= 1) { state.playing = false; syncPlayUI(); }
    refresh();
  }
  if (state.auto && !state.live && state.timing) cams.autoCut(state.p, state.timing);
  cams.tick(dt);
  stage.controls.update();
  stage.render();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- boot
cams.go('side', { snap: true });
requestAnimationFrame(frame);
api.loadSample()
  .then(({ result, source }) => { setResult(result); setStatus(source); })
  .catch(e => setStatus(e.message));
initPresets();

window.hawkeye = { state, stage, flight, cams, setResult, pitchLength };   // handy from the console
