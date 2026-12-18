import * as THREE from 'three';
import { pitchLength } from './coords.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export const CAMERA_NAMES = ['side', 'end', 'stumps', 'top', 'ball', 'wide'];

export function createCameras({ camera, controls, getBall }) {
  let goal = null, name = null;
  const listeners = [];

  const defs = {
    side:   () => ({ pos: V(25, 3, 0), look: V(0, 0.8, 0) }),
    end:    () => ({ pos: V(0.3, 2.4, pitchLength() / 2 + 7), look: V(0, 0.6, -2) }),
    // dead straight behind the bowler's stumps, lens zoomed in on the batter's (downloaded videos; it has no button).
    // High enough that the bounce label sits below the stumps instead of over them.
    front:  () => ({ pos: V(0, 3.4, pitchLength() / 2 + 7), look: V(0, 0.5, -pitchLength() / 2 + 1), zoom: 2.2 }),
    stumps: () => ({ pos: V(1.6, 0.7, -pitchLength() / 2 + 3.2), look: V(0, 0.45, -pitchLength() / 2) }),
    top:    () => ({ pos: V(0, 34, 0.6), look: V(0, 0, 0) }),
    wide:   () => ({ pos: V(14, 8, 15), look: V(0, 0.4, -1) }),
    // chase cam: rides behind and above the ball, looking down the pitch ahead of it
    ball:   () => {
      const b = getBall()?.position ?? V(0, 1, 0);
      return { pos: b.clone().add(V(0.7, 0.8, 3.4)), look: b.clone().add(V(0, -0.1, -6)), fast: true };
    },
  };

  function setZoom(z) {
    if (camera.zoom === z) return;
    camera.zoom = z;
    camera.updateProjectionMatrix();
  }

  function go(next, { snap = false } = {}) {
    if (!defs[next]) return;
    const changed = name !== next;
    name = next;
    goal = defs[next]();
    if (snap) { camera.position.copy(goal.pos); controls.target.copy(goal.look); setZoom(goal.zoom ?? 1); }
    if (changed || snap) listeners.forEach(fn => fn(name));
  }

  /** User grabbed the camera: stop driving it. */
  function release() {
    goal = null;
    if (name !== null) { name = null; listeners.forEach(fn => fn(null)); }
  }
  controls.addEventListener('start', release);

  function tick(dt) {
    if (!goal) return;
    if (name === 'ball') goal = defs.ball();
    const k = 1 - Math.exp(-dt * (goal.fast ? 9 : 4));
    camera.position.lerp(goal.pos, k);
    controls.target.lerp(goal.look, k);
    setZoom(THREE.MathUtils.lerp(camera.zoom, goal.zoom ?? 1, k));
  }

  /** Broadcast-style cuts, mirroring blender_vis.py: side-on -> end-on reveal -> stumps -> wide verdict. */
  function autoCut(p, timing) {
    const { padP } = timing;
    go(p >= 0.999 ? 'wide' : p < padP ? 'side' : p < padP + 0.6 * (1 - padP) ? 'end' : 'stumps');
  }

  return {
    go, tick, autoCut, release,
    get active() { return name; },
    onChange: fn => listeners.push(fn),
  };
}
