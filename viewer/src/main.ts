import * as THREE from 'three';

// Phase 0 skeleton: an empty scene that proves the Three.js + Vite toolchain.
// Terrain, controls and UI arrive in M2 (see docs/plan.md).

const canvas = document.querySelector<HTMLCanvasElement>('#scene');
if (!canvas) {
  throw new Error('Missing #scene canvas');
}

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87a5b8);

const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 5000);
camera.position.set(0, 1.7, 5);

scene.add(new THREE.HemisphereLight(0xdfefff, 0x5a4a3a, 1.0));
scene.add(new THREE.GridHelper(100, 100, 0x445566, 0x667788));

function resize(): void {
  const { clientWidth: w, clientHeight: h } = renderer.domElement;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

window.addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => renderer.render(scene, camera));
