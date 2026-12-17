import * as THREE from 'three';
import { toV } from './coords.js';
import { cumulative, cumFrac, locate, flightTiming, stageAt } from './logic.js';
import { verdictHex, verdictLabel, OBSERVED_HEX, BALL_VIS_SCALE, REAL_SPEED_FACTOR } from './config.js';

const RADIAL = 10;

function tube(points, color) {
  const curve = new THREE.CatmullRomCurve3(points.map(toV), false, 'centripetal');
  const segs = Math.max(32, points.length * 2);
  const mesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, segs, 0.02, RADIAL, false),
    // emissive > 1 so the bloom pass picks the trail up
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 2.2, roughness: 0.4 }));
  mesh.userData = { segs };
  return mesh;
}

function reveal(mesh, frac) {
  const n = Math.round(Math.min(1, Math.max(0, frac)) * mesh.userData.segs);
  mesh.geometry.setDrawRange(0, n * RADIAL * 6);
  mesh.visible = n > 0;
}

function ballTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#b3121a'; g.fillRect(0, 0, 256, 128);
  g.strokeStyle = '#f2e7c9'; g.lineWidth = 2;
  for (const y of [56, 72]) { g.setLineDash([5, 4]); g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
  g.setLineDash([]); g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(0, 64); g.lineTo(256, 64); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function label(text, color = '#ffffff') {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 30px -apple-system, "Inter", "Segoe UI", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = 'rgba(8,14,28,.78)';
  const w = g.measureText(text).width + 36;
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 48, 10); g.fill();
  g.fillStyle = color; g.fillText(text, 128, 33);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.scale.set(1.5, 0.375, 1);
  s.renderOrder = 10;
  return s;
}

function ring(radius, color, tubeR = 0.012) {
  return new THREE.Mesh(new THREE.TorusGeometry(radius, tubeR, 12, 48), new THREE.MeshBasicMaterial({ color }));
}

export function createFlight(scene) {
  const group = new THREE.Group();
  scene.add(group);

  let path = [], cumObs = [], cumPred = [], data = null, live = false, timing = null;
  let obsTube, predTube, ball, bounceMark, padMark, impactMark;

  function clear() {
    group.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
    group.clear();
  }

  function set(result, opts = {}) {
    clear();
    data = result;
    live = !!opts.live;
    const { observed, predicted } = result;
    path = observed.concat(predicted);
    cumObs = cumulative(observed);
    cumPred = cumulative(predicted);
    timing = flightTiming(result, REAL_SPEED_FACTOR);

    const vColor = verdictHex(result.impact.verdict);
    obsTube = tube(observed, OBSERVED_HEX);
    predTube = tube(predicted, vColor);

    ball = new THREE.Mesh(
      new THREE.SphereGeometry(result.geometry.ball_radius * BALL_VIS_SCALE, 32, 20),
      new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.35 }));
    ball.castShadow = true;

    bounceMark = new THREE.Group();
    const bRing = ring(0.14, 0xffd54a, 0.014);
    bRing.rotation.x = -Math.PI / 2;
    const bLabel = label('BOUNCE', '#ffd54a');
    bLabel.position.y = 0.45;
    bounceMark.add(bRing, bLabel);
    bounceMark.position.copy(toV(result.bounce)).setY(0.012);

    padMark = new THREE.Group();
    padMark.add(ring(0.09, 0xffffff), new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })));
    const pLabel = label('IMPACT');
    pLabel.position.y = 0.4;
    padMark.add(pLabel);
    padMark.position.copy(toV(result.pad));

    impactMark = new THREE.Group();
    impactMark.add(ring(0.1, vColor), new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: vColor })));
    const iLabel = label(verdictLabel(result.impact.verdict), '#' + vColor.toString(16).padStart(6, '0'));
    iLabel.position.y = 0.42;
    impactMark.add(iLabel);
    impactMark.position.copy(toV(predicted[predicted.length - 1])).add(new THREE.Vector3(0, 0, 0.02));

    group.add(obsTube, predTube, ball, bounceMark, padMark, impactMark);
    return timing;
  }

  /** Move everything to progress p (0..1). Returns the playback stage (see stageAt). */
  function apply(p) {
    if (!data) return 0;
    const y = timing.y0 + p * (timing.yEnd - timing.y0);
    const { i, u } = locate(path, y);
    ball.position.copy(toV(path[i])).lerp(toV(path[Math.min(i + 1, path.length - 1)]), u);
    ball.rotation.x = p * 42;                                   // visible seam spin

    const f = i + u, nObs = data.observed.length;
    reveal(obsTube, cumFrac(cumObs, Math.min(f, nObs - 1)));
    reveal(predTube, live ? 1 : f < nObs ? 0 : cumFrac(cumPred, Math.min(f - nObs, data.predicted.length - 1)));

    const stage = live ? 3 : stageAt(p, timing);
    bounceMark.visible = stage >= 1;
    padMark.visible = stage >= 2;
    impactMark.visible = stage >= 3;
    return stage;
  }

  return {
    set, apply,
    get timing() { return timing; },
    get ball() { return ball; },
  };
}
