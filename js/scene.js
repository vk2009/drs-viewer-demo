import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { setPitchLength, pitchLength } from './coords.js';

const HORIZON = 0x1b2c48;

function rng(seed) {                       // deterministic noise so the pitch looks the same every load
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

function canvasTexture(w, h, draw, { repeat, srgb = true, maxAniso = 1 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  t.anisotropy = maxAniso;
  return t;
}

export function createStage(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);
  const aniso = renderer.capabilities.getMaxAnisotropy();

  const scene = new THREE.Scene();
  scene.background = canvasTexture(2, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#070c18');
    grad.addColorStop(0.62, '#12203a');
    grad.addColorStop(1, '#' + HORIZON.toString(16));
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
  scene.fog = new THREE.Fog(HORIZON, 50, 150);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 400);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 1.2;
  controls.maxDistance = 90;

  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x1d3b22, 0.85));
  const sun = new THREE.DirectionalLight(0xfff3dc, 2.4);
  sun.position.set(9, 24, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 70 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);

  // ---- post-processing (glow); falls back to direct rendering if unavailable or switched off
  let composer = null, bloom = null, glow = true;
  try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.55, 0.92);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  } catch (e) {
    console.warn('Glow disabled:', e);
    composer = null; glow = false;
  }

  let sized = false, capturing = false;
  function resize() {
    if (capturing) return;                              // a video is being rendered at its own size
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) { sized = false; return; }          // hidden tab/pane: skip; the observer fires again when it has a size
    renderer.setSize(w, h);
    composer?.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = camera.aspect >= 1.2 ? 40 : Math.min(70, 40 + (1.2 - camera.aspect) * 40);   // widen on portrait screens
    camera.updateProjectionMatrix();
    sized = true;
  }
  new ResizeObserver(resize).observe(container);
  resize();

  // ---- static world
  let world = null;

  function box(w, h, d, color, x, y, z, { shadow = false, rough = 0.9 } = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color, roughness: rough }));
    m.position.set(x, y, z);
    m.receiveShadow = true;
    m.castShadow = shadow;
    return m;
  }

  function buildWorld(geom) {
    if (world) { scene.remove(world); world.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }); }
    setPitchLength(geom.pitch_length);
    const L = pitchLength();
    world = new THREE.Group();

    // Mown outfield
    const grass = canvasTexture(64, 512, (g, w, h) => {
      const bands = 32;
      for (let i = 0; i < bands; i++) {
        g.fillStyle = i % 2 ? '#1f6a30' : '#1a5c29';
        g.fillRect(0, (i * h) / bands, w, h / bands + 1);
      }
    }, { maxAniso: aniso });
    const field = new THREE.Mesh(new THREE.CircleGeometry(80, 96), new THREE.MeshStandardMaterial({ map: grass, roughness: 1 }));
    field.rotation.x = -Math.PI / 2;
    field.position.y = -0.003;
    field.receiveShadow = true;
    world.add(field);

    const rope = new THREE.Mesh(new THREE.RingGeometry(69.7, 70, 128), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
    rope.rotation.x = -Math.PI / 2;
    rope.position.y = 0;
    world.add(rope);

    // Pitch with subtle wear
    const rnd = rng(7);
    const dirt = canvasTexture(128, 512, (g, w, h) => {
      g.fillStyle = '#c9b27c'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 3500; i++) {
        const a = rnd() * 0.16;
        g.fillStyle = rnd() > 0.5 ? `rgba(90,70,35,${a})` : `rgba(255,245,215,${a})`;
        g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 3);
      }
      for (const cy of [0.16, 0.84]) {                      // worn patches at each end
        const grad = g.createRadialGradient(w / 2, h * cy, 2, w / 2, h * cy, w * 0.55);
        grad.addColorStop(0, 'rgba(110,85,45,.35)'); grad.addColorStop(1, 'rgba(110,85,45,0)');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
      }
    }, { maxAniso: aniso });
    const pitch = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.004, L + 2.6), new THREE.MeshStandardMaterial({ map: dirt, roughness: 0.95 }));
    pitch.receiveShadow = true;
    world.add(pitch);

    // Creases: bowling (stump line) and popping (1.22 m in front)
    for (const y of [0, 1.22, L - 1.22, L]) world.add(box(2.64, 0.005, 0.05, 0xffffff, 0, 0.003, L / 2 - y));

    // Wicket-to-wicket zone: a faint red strip between the lines of off and leg stump (outer edges of the outer
    // stumps), from one set of stumps to the other, edged a little stronger so the stump lines read
    const STUMP_R = 0.0175;
    const zx0 = geom.stump_x[0] - STUMP_R, zx1 = geom.stump_x[2] + STUMP_R;
    const zoneMat = (opacity) => new THREE.MeshBasicMaterial({
      color: 0xe8222e, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const strip = (x0, x1, opacity) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, L), zoneMat(opacity));
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, 0.006, 0);           // just above the creases, pitch centred on the origin
      m.renderOrder = 1;
      return m;
    };
    const EDGE = 0.012;
    world.add(strip(zx0, zx1, 0.16), strip(zx0, zx0 + EDGE, 0.45), strip(zx1 - EDGE, zx1, 0.45));

    // Wickets
    const stumpMat = new THREE.MeshStandardMaterial({ color: 0xf1e6c8, roughness: 0.45 });
    for (const y of [0, L]) {
      for (const x of geom.stump_x) {
        const s = new THREE.Mesh(new THREE.CylinderGeometry(0.0175, 0.0175, geom.stump_top_z, 16), stumpMat);
        s.position.set(x, geom.stump_top_z / 2, L / 2 - y);
        s.castShadow = true;
        world.add(s);
      }
      for (const cx of [(geom.stump_x[0] + geom.stump_x[1]) / 2, (geom.stump_x[1] + geom.stump_x[2]) / 2]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.115, 8), stumpMat);
        b.rotation.z = Math.PI / 2;
        b.position.set(cx, geom.stump_top_z + 0.006, L / 2 - y);
        b.castShadow = true;
        world.add(b);
      }
    }
    scene.add(world);
  }

  /** Render at a fixed size (a video frame) until endCapture(); fov overrides the field of view (degrees). */
  function beginCapture(w, h, fov) {
    capturing = true;
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);                      // the on-screen canvas keeps its CSS size meanwhile
    composer?.setPixelRatio?.(1);
    composer?.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = fov ?? 40;
    camera.updateProjectionMatrix();
    sized = true;
  }
  function endCapture() {
    capturing = false;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    composer?.setPixelRatio?.(Math.min(devicePixelRatio, 2));
    resize();
  }

  function setGlow(on) { glow = !!composer && on; return glow; }

  function render() {
    if (!sized) return;
    if (glow) composer.render(); else renderer.render(scene, camera);
  }

  return {
    renderer, scene, camera, controls, resize, render, buildWorld, setGlow, beginCapture, endCapture,
    get glow() { return glow; },
    get glowAvailable() { return !!composer; },
    get hasWorld() { return !!world; },
  };
}
