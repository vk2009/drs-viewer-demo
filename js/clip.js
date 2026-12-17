// Upload a match clip -> server tracks it (PlayViz), finds the pitch, fits the 3D flight -> verdict.
// Shows progress, and the clip's frame with the pitch outline. Tracking waits until its corners are confirmed;
// they can be zoomed in on, dragged, and changed and re-run later.
import * as api from './api.js';
import { $ } from './ui.js';
import { initTrackedPlayer } from './tracked.js';

const POLL_MS = 1000;
const LABELS = ['near L', 'near R', 'far R', 'far L'];
const SVG_NS = 'http://www.w3.org/2000/svg';

/** How the end of the flight (the pad hit) was found, for the status lines. Empty for results from before this. */
export function padNote(t) {
  if (!t?.pad_source) return '';
  const n = t.ricochet_frames_dropped;
  const how = n ? `${n} sighting${n > 1 ? 's' : ''} after it ${n > 1 ? 'were' : 'was'} the ricochet, left out`
    : t.pad_source === 'playviz_impact' ? 'PlayViz saw the hit' : 'end of the track';
  return ` · pad hit: frame ${Math.round(t.pad_frame)} (${how})`;
}

export function initClipUpload({ onResult, onError }) {
  // no text selection or image dragging in the outline editor: either makes the panel auto-scroll mid-drag
  for (const ev of ['selectstart', 'dragstart']) $('pitch-svg').addEventListener(ev, e => e.preventDefault());
  let canRun = false;                                // pitch-go has something to do (confirm, retry or re-run)
  let current = null;                                // the clip job last shown
  const tracked = initTrackedPlayer();
  $('clip-tracked').addEventListener('click', () => current?.tracked && tracked.open(current));
  let clipId = null;
  let timer = null;
  let corners = null;            // [[u, v] x4] in image pixels
  let shownFrame = null;

  const status = (text, progress) => {
    $('clip-status').textContent = text;
    const bar = $('clip-progress');
    bar.hidden = progress == null;
    if (progress != null) bar.value = progress;
  };
  const busy = on => { $('clip-go').disabled = on; $('pitch-go').disabled = on || !canRun; };

  // ------------------------------------------------------------ pitch outline editor
  // The frame is drawn inside a margin, so a corner can sit (and be dragged) outside the picture: outlines
  // often need one there, e.g. a pitch wider than the frame at the bottom.
  // Zoom (pinch, Ctrl/Cmd+scroll, double-click, the buttons, or a corner's button) to place corners precisely;
  // drag the picture to pan. Handles keep the same size on screen at any zoom, so they never hide the spot
  // they mark, and a loupe magnifies the corner being moved. Arrow keys nudge the selected corner.
  const MARGIN = 0.25;                               // of the frame's width/height, on every side
  const GRAB_PX = 16;                                // a press this close (screen px) to a corner grabs it
  const HANDLE_PX = 7;                               // handle ring radius on screen
  const MAX_ZOOM = 24;
  const CORNER_ZOOM = 6;                             // a corner's button zooms at least this far in on it
  const LOUPE_ZOOM = 5;                              // the loupe magnifies the view this much more
  const NUDGE_PX = 0.25;                             // image px per arrow key press (Shift: x10)
  const defaultCorners = ([w, h]) => [[w * 0.3, h * 0.9], [w * 0.7, h * 0.9], [w * 0.56, h * 0.45], [w * 0.44, h * 0.45]];
  let frameSize = null;
  let frameUrl = null;
  let full = null;                                   // the whole editable area (frame + margin), image px
  let view = null;                                   // the part of it on screen: the SVG viewBox
  let selected = 0;                                  // corner the arrow keys move
  let refresh = () => {};                            // redraws handles/loupe after corners or zoom change

  const handleRadius = ([w, h]) => Math.max(w, h) * 0.011;
  function clampCorner([u, v], [w, h]) {
    const pad = handleRadius([w, h]) * 1.2;          // keep the whole handle inside the margin, so it's grabbable
    const mx = w * MARGIN - pad, my = h * MARGIN - pad;
    return [Math.min(Math.max(u, -mx), w + mx), Math.min(Math.max(v, -my), h + my)];
  }

  const el = (tag, attrs = {}) => {
    const e = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
    return e;
  };
  const zoomLevel = () => full.w / view.w;
  /** image px per screen px at the current zoom */
  const unit = () => view.w / ($('pitch-svg').getBoundingClientRect().width || 1);

  function setView(x, y, w) {
    w = Math.min(Math.max(w, full.w / MAX_ZOOM), full.w);
    const h = w * full.h / full.w;                   // same aspect as the whole area: the SVG never resizes
    x = Math.min(Math.max(x, full.x), full.x + full.w - w);
    y = Math.min(Math.max(y, full.y), full.y + full.h - h);
    view = { x, y, w, h };
    $('pitch-svg').setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
    $('pitch-zoom-level').textContent = `${Math.round(zoomLevel() * 100)}%`;
    $('pitch-zoom-out').disabled = zoomLevel() <= 1.001;
    $('pitch-zoom-in').disabled = zoomLevel() >= MAX_ZOOM - 1e-6;
    $('pitch-view').classList.toggle('zoomed', zoomLevel() > 1.001);
    refresh();
  }
  /** zoom by `factor`, keeping image point (px, py) where it is on screen */
  function zoomAt(px, py, factor) {
    const w = Math.min(Math.max(view.w / factor, full.w / MAX_ZOOM), full.w), k = w / view.w;
    setView(px - (px - view.x) * k, py - (py - view.y) * k, w);
  }
  const zoomCentre = factor => zoomAt(view.x + view.w / 2, view.y + view.h / 2, factor);
  function centreOn([u, v], zoom) {
    const w = full.w / zoom;
    setView(u - w / 2, v - w * full.h / full.w / 2, w);
  }
  const fit = () => setView(full.x, full.y, full.w);

  function drawPitch() {
    const svg = $('pitch-svg');
    const [w, h] = frameSize;
    const mx = w * MARGIN, my = h * MARGIN;
    full = { x: -mx, y: -my, w: w + 2 * mx, h: h + 2 * my };
    view ??= { ...full };
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.innerHTML = '';
    svg.append(el('rect', { x: -mx, y: -my, width: w + 2 * mx, height: h + 2 * my, class: 'margin' }),
      el('image', { href: frameUrl, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none' }),
      el('rect', { x: 0, y: 0, width: w, height: h, class: 'frame' }));
    const poly = el('polygon');
    svg.append(poly);
    const handles = corners.map((c, i) => {
      const ring = el('circle', { class: 'handle' });
      const pin = el('circle', { class: 'pin' });
      const label = el('text');
      label.textContent = LABELS[i];
      svg.append(ring, pin, label);
      return { ring, pin, label };
    });

    // the loupe: the same picture, magnified around the corner being moved, with a crosshair on it
    const loupe = $('pitch-loupe');
    loupe.innerHTML = '';
    const lpoly = el('polygon');
    const cross = [el('line'), el('line')];
    loupe.append(el('rect', { x: -mx, y: -my, width: w + 2 * mx, height: h + 2 * my, class: 'margin' }),
      el('image', { href: frameUrl, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none' }), lpoly, ...cross);
    let loupeTimer = null;
    function showLoupe(i, linger = 0) {
      clearTimeout(loupeTimer);
      const box = $('pitch-loupe');
      const span = Math.max(view.w / LOUPE_ZOOM, 8);  // image px across the loupe
      const [u, v] = corners[i];
      box.setAttribute('viewBox', `${u - span / 2} ${v - span / 2} ${span} ${span}`);
      lpoly.setAttribute('points', corners.map(c => c.join(',')).join(' '));
      const a = span * 0.06, gap = span * 0.012;
      cross[0].setAttribute('x1', u - a); cross[0].setAttribute('x2', u + a);
      cross[0].setAttribute('y1', v); cross[0].setAttribute('y2', v);
      cross[1].setAttribute('x1', u); cross[1].setAttribute('x2', u);
      cross[1].setAttribute('y1', v - a); cross[1].setAttribute('y2', v + a);
      cross.forEach(c => c.setAttribute('stroke-dasharray', `${a - gap} ${2 * gap}`));
      // keep it out of the way: the side of the view away from the corner
      const left = (u - view.x) / view.w > 0.5, top = (v - view.y) / view.h > 0.5;
      box.style.left = left ? '8px' : ''; box.style.right = left ? '' : '8px';
      box.style.top = top ? '8px' : ''; box.style.bottom = top ? '' : '8px';
      box.removeAttribute('hidden');
      if (linger) loupeTimer = setTimeout(() => box.setAttribute('hidden', ''), linger);
    }
    const hideLoupe = () => { clearTimeout(loupeTimer); $('pitch-loupe').setAttribute('hidden', ''); };

    function update() {
      const k = unit();                               // handles keep their size on screen
      poly.setAttribute('points', corners.map(c => c.join(',')).join(' '));
      handles.forEach(({ ring, pin, label }, i) => {
        const [u, v] = corners[i];
        ring.setAttribute('cx', u); ring.setAttribute('cy', v); ring.setAttribute('r', HANDLE_PX * k);
        pin.setAttribute('cx', u); pin.setAttribute('cy', v); pin.setAttribute('r', 1.6 * k);
        ring.classList.toggle('selected', i === selected);
        label.setAttribute('x', u + HANDLE_PX * k * 1.5); label.setAttribute('y', v - HANDLE_PX * k * 1.1);
        label.style.fontSize = `${13 * k}px`;
        label.style.strokeWidth = `${3 * k}px`;
      });
      document.querySelectorAll('#pitch-corners button').forEach((b, i) =>
        b.setAttribute('aria-pressed', String(i === selected)));
    }
    refresh = update;

    const toFrame = ev => {
      const p = svg.createSVGPoint();
      p.x = ev.clientX; p.y = ev.clientY;
      return p.matrixTransform(svg.getScreenCTM().inverse());
    };

    // Gestures: one pointer near a corner moves it (keeping where it was grabbed, so it doesn't jump to the
    // pointer); one pointer elsewhere pans; two pointers pinch-zoom. The svg keeps the pointers, and the panel
    // can't scroll meanwhile, so it can't auto-scroll under the pointer and carry a corner off with it.
    const pointers = new Map();
    let gesture = null, drawer = null, scrollTop = 0;
    const pinchState = () => {
      const [a, b] = [...pointers.values()];
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };
    svg.onpointerdown = e => {
      e.preventDefault();
      svg.focus({ preventScroll: true });
      svg.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        drawer = $('drawer'); scrollTop = drawer.scrollTop;
        drawer.style.overflow = 'hidden';
      }
      if (pointers.size === 2) {                      // second finger: whatever the first did becomes a pinch
        if (gesture?.kind === 'corner') handles[gesture.i].ring.classList.remove('active');
        hideLoupe();
        gesture = { kind: 'pinch', ...pinchState() };
        return;
      }
      if (pointers.size > 2) return;
      const q = toFrame(e);
      const dist = corners.map(([u, v]) => Math.hypot(u - q.x, v - q.y));
      const i = dist.indexOf(Math.min(...dist));
      if (dist[i] <= GRAB_PX * unit()) {
        selected = i;
        gesture = { kind: 'corner', i, off: [corners[i][0] - q.x, corners[i][1] - q.y] };
        handles[i].ring.classList.add('active');
        svg.classList.add('dragging');
        update();
        showLoupe(i);
      } else {
        gesture = { kind: 'pan', x: e.clientX, y: e.clientY, view: { ...view }, k: unit() };
        svg.classList.add('panning');
      }
    };
    svg.onpointermove = e => {
      if (!pointers.has(e.pointerId)) return;
      e.preventDefault();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (drawer) drawer.scrollTop = scrollTop;       // never let the panel scroll mid-gesture
      if (gesture?.kind === 'corner') {
        const p = toFrame(e);
        corners[gesture.i] = clampCorner([p.x + gesture.off[0], p.y + gesture.off[1]], frameSize);
        update();
        showLoupe(gesture.i);
      } else if (gesture?.kind === 'pan') {
        const { view: v0, k } = gesture;
        setView(v0.x - (e.clientX - gesture.x) * k, v0.y - (e.clientY - gesture.y) * k, v0.w);
      } else if (gesture?.kind === 'pinch' && pointers.size === 2) {
        const now = pinchState();
        const m = toFrame({ clientX: now.cx, clientY: now.cy });
        zoomAt(m.x, m.y, now.d / gesture.d);
        const k = unit();                             // and follow the fingers' midpoint
        setView(view.x - (now.cx - gesture.cx) * k, view.y - (now.cy - gesture.cy) * k, view.w);
        Object.assign(gesture, now);
      }
    };
    svg.onpointerup = svg.onpointercancel = e => {
      if (!pointers.delete(e.pointerId)) return;
      if (gesture?.kind === 'corner') handles[gesture.i].ring.classList.remove('active');
      svg.classList.remove('dragging', 'panning');
      hideLoupe();
      gesture = null;                                 // lifting one finger of a pinch ends it
      if (!pointers.size && drawer) {
        drawer.style.overflow = '';
        drawer.scrollTop = scrollTop;
        drawer = null;
      }
    };
    // Pinch on a trackpad (or Ctrl/Cmd + scroll) zooms; once zoomed in, plain scrolling pans. Fully zoomed out,
    // plain scrolling still scrolls the panel.
    svg.onwheel = e => {
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const p = toFrame(e);
        zoomAt(p.x, p.y, Math.exp(-Math.max(-60, Math.min(60, e.deltaY * scale)) * 0.008));
      } else if (zoomLevel() > 1.001) {
        e.preventDefault();
        const k = unit();
        setView(view.x + e.deltaX * scale * k, view.y + e.deltaY * scale * k, view.w);
      }
    };
    svg.ondblclick = e => {
      e.preventDefault();
      const p = toFrame(e);
      zoomAt(p.x, p.y, e.shiftKey ? 0.5 : 2);
    };
    svg.onkeydown = e => {
      const step = NUDGE_PX * (e.shiftKey ? 10 : 1);
      const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (move) {
        corners[selected] = clampCorner([corners[selected][0] + move[0], corners[selected][1] + move[1]], frameSize);
        update();
        showLoupe(selected, 900);
      } else if (e.key === '+' || e.key === '=') zoomCentre(1.5);
      else if (e.key === '-' || e.key === '_') zoomCentre(1 / 1.5);
      else if (e.key === '0') fit();
      else if (['1', '2', '3', '4'].includes(e.key)) { selected = +e.key - 1; update(); }
      else return;
      e.preventDefault();
      e.stopPropagation();                            // not the viewer's own shortcuts (arrows step frames)
    };
    setView(view.x, view.y, view.w);
  }

  // corner buttons: select a corner and zoom in on it
  $('pitch-corners').innerHTML = LABELS.map((l, i) =>
    `<button type="button" data-i="${i}" aria-pressed="false" title="Zoom to the ${l} corner (key ${i + 1} selects it)">${l}</button>`).join('');
  $('pitch-corners').addEventListener('click', e => {
    const i = +e.target.closest('button')?.dataset.i;
    if (!corners || Number.isNaN(i)) return;
    selected = i;
    centreOn(corners[i], Math.max(zoomLevel(), CORNER_ZOOM));
    $('pitch-svg').focus({ preventScroll: true });
  });
  $('pitch-zoom-in').addEventListener('click', () => full && zoomCentre(1.5));
  $('pitch-zoom-out').addEventListener('click', () => full && zoomCentre(1 / 1.5));
  $('pitch-zoom-fit').addEventListener('click', () => full && fit());
  new ResizeObserver(() => refresh()).observe($('pitch-svg'));   // handle sizes are in screen px

  function showFrame(clip) {
    if (!clip.frame_url || shownFrame === clip.id) return;
    shownFrame = clip.id;
    frameSize = clip.image_size;
    frameUrl = clip.frame_url;
    view = null;                                      // a new frame starts fully zoomed out
    selected = 0;
    // no automatic outline: a starting box to drag; any corner beyond the margin is brought back within reach
    corners = (clip.pitch?.corners ?? defaultCorners(frameSize)).map(c => clampCorner(c, frameSize));
    const behind = clip.pitch?.behind_m || 0;                // show how this clip's outline was last set
    $('pitch-top').value = clip.pitch?.top_edge || (behind > 0 ? 'pitch_end' : behind < 0 ? 'popping_crease' : 'stumps');
    $('pitch-bottom').value = clip.pitch?.bottom_edge || 'line';
    $('pitch-behind').value = behind > 0 ? behind : '';
    $('pitch-length').value = clip.pitch?.bottom_edge === 'line' && clip.pitch?.length_m ? clip.pitch.length_m : '';
    syncEdgeFields();
    $('pitch-box').hidden = false;
    $('drawer').classList.add('wide');
    drawPitch();
  }

  $('pitch-reset').addEventListener('click', () => {
    if (!frameSize) return;
    corners = defaultCorners(frameSize);
    view = null;
    drawPitch();
  });

  // ------------------------------------------------------------ job state
  function describe(clip) {
    const t = clip.result?.tracking;
    switch (clip.status) {
      case 'done':
        return `${t.rough ? '⚠ ROUGH VERDICT · ' : ''}Done · ${t.fps.toFixed(0)} fps · ${t.used} 3D points · ~${Math.round(t.speed_mph)} mph · fit ${t.pixel_rms_pre}/${t.pixel_rms_post} px (${t.fit_sigma.join('/')}× track blur)` +
               padNote(t) +
               ` · camera ${t.calibration.position_m.map(v => v.toFixed(1)).join(', ')} m` +
               ` · outline ${t.calibration.length_m} m (${t.calibration.length_source.replaceAll('_', ' ')})` +
               (t.warnings?.length ? `\n⚠ ${t.warnings.join('\n⚠ ')}` : '');
      case 'confirm_pitch': return clip.pitch
        ? 'Pitch found. Check the yellow outline -- zoom in on each corner and drag any that are off -- then press ' +
          '"Confirm corners & track". Nothing is tracked until you do.'
        : 'The pitch wasn\'t found automatically: drag the four corners onto it (zoom in to place them exactly), ' +
          'then press "Confirm corners & track".';
      case 'needs_pitch': return 'Ball tracked, but the pitch wasn\'t found: drag the corners onto it and re-run.';
      case 'error': return `Stopped: ${clip.error}`;
      case 'cancelled': return 'Cancelled. Upload the clip again to track it.';
      default: return `${clip.stage[0].toUpperCase()}${clip.stage.slice(1)}…`;
    }
  }

  function handle(clip) {
    current = clip;
    $('clip-tracked').hidden = !clip.tracked;
    showFrame(clip);
    // confirm_pitch waits for the user, so polling stops there too
    const finished = ['done', 'error', 'needs_pitch', 'cancelled', 'confirm_pitch'].includes(clip.status);
    // before tracking, the button confirms the corners and starts PlayViz (or retries it after an error)
    const confirming = !clip.tracked && (clip.status === 'confirm_pitch' || (clip.status === 'error' && !!clip.image_size));
    canRun = clip.tracked || confirming;
    $('pitch-go').textContent = clip.tracked ? 'Re-run with these corners' : 'Confirm corners & track';
    $('pitch-go').classList.toggle('primary', !clip.tracked);
    $('pitch-box').classList.toggle('confirming', clip.status === 'confirm_pitch');
    $('clip-actions').hidden = false;
    $('clip-cancel').hidden = finished || clip.tracked;
    status(describe(clip), finished ? null : clip.progress);
    if (clip.status === 'done') onResult(clip.result, clip);
    if (finished) { clearTimeout(timer); timer = null; busy(false); }
    else { timer = setTimeout(poll, POLL_MS); $('pitch-go').disabled = true; }
  }

  async function poll() {
    try { handle(await api.getClip(clipId)); }
    catch (e) { status(`Lost the job: ${e.message}`); busy(false); }
  }

  $('clip-go').addEventListener('click', async () => {
    onError('');
    const file = $('clip-file').files[0];
    if (!file) { onError('Pick a video first.'); return; }
    clearTimeout(timer);
    busy(true);
    shownFrame = null;
    $('pitch-box').hidden = true;
    status(`Uploading ${file.name} (${(file.size / 1e6).toFixed(1)} MB)…`, 0);
    try {
      const clip = await api.uploadClip(file, {
        batter: $('clip-batter').value, realFps: +$('clip-fps').value || undefined, dedup: $('clip-dedup').checked,
      });
      clipId = clip.id;
      handle(clip);
      listPrevious();
    } catch (e) { status(''); busy(false); onError(e.message); }
  });

  function syncEdgeFields() {
    $('pitch-behind-wrap').hidden = $('pitch-top').value !== 'pitch_end';
    $('pitch-length-wrap').hidden = $('pitch-bottom').value !== 'line';   // both edges on creases: length known
  }
  $('pitch-top').addEventListener('change', syncEdgeFields);
  $('pitch-bottom').addEventListener('change', syncEdgeFields);

  $('clip-cancel').addEventListener('click', async () => {
    if (!clipId) return;
    onError('');
    try { clearTimeout(timer); handle(await api.cancelClip(clipId)); listPrevious(); }
    catch (e) { onError(e.message); poll(); }
  });

  $('clip-delete').addEventListener('click', async () => {
    if (!clipId) return;
    const name = $('clip-previous').selectedOptions[0]?.textContent || 'this clip';
    if (!confirm(`Delete ${clipId === $('clip-previous').value ? name : 'this clip'} and its files from the server?`)) return;
    onError('');
    try {
      clearTimeout(timer);
      await api.deleteClip(clipId);
      clipId = null; shownFrame = null; corners = null; canRun = false; current = null;
      $('pitch-box').hidden = true;
      $('clip-actions').hidden = true;
      $('drawer').classList.remove('wide');
      status('Clip deleted.');
      busy(false);
      listPrevious();
    } catch (e) { onError(e.message); }
  });

  // clips uploaded earlier (kept on the server across restarts)
  async function listPrevious() {
    let rows;
    try { rows = await api.listClips(); } catch { return; }
    const sel = $('clip-previous');
    sel.hidden = !rows.length;
    sel.innerHTML = '<option value="">Open a previous clip…</option>' + rows.map(r =>
      `<option value="${r.id}">${r.filename.replace(/[<>&"]/g, '')} · ${new Date(r.created * 1000).toLocaleString()} · ${r.status.replace('_', ' ')}</option>`).join('');
  }
  $('clip-previous').addEventListener('change', async e => {
    if (!e.target.value) return;
    onError('');
    clearTimeout(timer);
    clipId = e.target.value;
    shownFrame = null;
    try { handle(await api.getClip(clipId)); } catch (err) { onError(err.message); }
  });
  listPrevious();

  $('pitch-go').addEventListener('click', async () => {
    if (!clipId || !corners) return;
    onError('');
    const confirming = $('pitch-go').textContent.startsWith('Confirm');
    canRun = false;
    busy(true);
    status(confirming ? 'Starting tracking with your corners…' : 'Re-running with your corners…', confirming ? 0.05 : 0.97);
    try {
      handle(await api.setClipPitch(clipId, corners.map(c => c.map(v => Math.round(v * 10) / 10)), $('clip-batter').value,
        { lengthM: +$('pitch-length').value || null, widthM: +$('pitch-width').value || null,
          realFps: +$('clip-fps').value || null, topEdge: $('pitch-top').value, bottomEdge: $('pitch-bottom').value,
          behindM: $('pitch-behind').value === '' ? null : +$('pitch-behind').value }));
    }
    catch (e) { canRun = true; busy(false); status(''); onError(e.message); }
  });

  return { watchTracked: tracked.open };
}
