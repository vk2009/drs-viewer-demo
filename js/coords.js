import * as THREE from 'three';

// Engine coords: X lateral (+off / -leg), Y down pitch (0 = bowler's stumps), Z up.
// Three.js is Y-up, so engine (x, y, z) -> three (x, z, L/2 - y): a proper rotation with the pitch centred on the
// origin. Bowler at +z, batter at -z; looking from the bowler's end, +x (off) is on the right.
let L = 20.1168;
export const setPitchLength = v => { L = v; };
export const pitchLength = () => L;
export const toV = ([x, y, z]) => new THREE.Vector3(x, z, L / 2 - y);
