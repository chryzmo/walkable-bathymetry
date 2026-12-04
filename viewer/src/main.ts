import * as THREE from 'three';

import { loadArena, loadIndex } from './bundle/load';
import type { Arena, IndexEntry } from './bundle/types';
import { FirstPersonController } from './player/controller';
import { type Ground, PlayerPhysics } from './player/physics';
import { Heightfield } from './terrain/heightfield';
import { displayHeight } from './terrain/heightRule';
import { Terrain } from './terrain/mesh';
import { Hud } from './ui/hud';
import { TideSlider } from './ui/tideSlider';
import { ViewControls } from './ui/viewControls';

const ARENAS_ROOT = 'arenas';
const ARENA_NAME = /^[A-Za-z0-9_-]+$/;
const HUD_INTERVAL_MS = 100;

function element<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

async function chooseArena(params: URLSearchParams): Promise<IndexEntry> {
  const index = await loadIndex(ARENAS_ROOT).catch(() => ({ arenas: [] }));
  const wanted = params.get('arena');
  if (wanted !== null) {
    if (!ARENA_NAME.test(wanted)) throw new Error(`invalid arena name: ${wanted}`);
    // Development arenas (names starting with _) are not in the index.
    return (
      index.arenas.find((a) => a.name === wanted) ?? { name: wanted, title: wanted, path: wanted }
    );
  }
  const first = index.arenas[0];
  if (!first) throw new Error('no arenas listed in arenas/index.json');
  return first;
}

/** Nearest pixel to the center that is underwater at the default tide. */
function spawnPoint(arena: Arena, hf: Heightfield): { x: number; z: number } {
  const n = hf.size;
  const tide = arena.manifest.tide.default;
  let best = { x: 0, z: 0 };
  let bestDist = Infinity;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (displayHeight(arena.elevation[i] ?? 0, arena.mask[i] ?? 0, tide, 1).isShelf) continue;
      const p = hf.pixelToWorld(r, c);
      const d = p.x * p.x + p.z * p.z;
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
  }
  return best;
}

async function start(): Promise<void> {
  const status = element<HTMLElement>('#status');
  const params = new URLSearchParams(location.search);
  const entry = await chooseArena(params);
  status.textContent = `Loading ${entry.title}…`;
  const arena = await loadArena(
    `${ARENAS_ROOT}/${entry.path}`,
    entry.preview ? `${ARENAS_ROOT}/${entry.preview}` : undefined,
  );
  const { manifest } = arena;
  document.title = `${manifest.title} · Walkable Bathymetry`;
  element<HTMLElement>('#attribution').textContent = manifest.attribution;

  const canvas = element<HTMLCanvasElement>('#scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xb7c8d4);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 5000);

  const heightfield = new Heightfield(arena);
  const state = { tide: manifest.tide.default, exaggeration: 1 };
  const terrain = new Terrain(arena, heightfield, state);
  scene.add(terrain.group);

  const ground: Ground = {
    heightAt: (x, z) => heightfield.displayHeightAt(x, z, state.tide, state.exaggeration),
    normalAt: (x, z) => heightfield.normalAt(x, z, state.tide, state.exaggeration),
    clamp: (x, z, margin) => heightfield.clampToArena(x, z, margin),
  };
  const physics = new PlayerPhysics(ground);
  const spawn = spawnPoint(arena, heightfield);
  physics.spawn(spawn.x, spawn.z);

  const overlay = element<HTMLElement>('#overlay');
  const controller = new FirstPersonController(physics, camera, canvas, (locked) => {
    overlay.hidden = locked;
  });
  applyDebugView(params, controller);

  new TideSlider(element('#tide'), manifest.tide, (tide) => {
    state.tide = tide;
    terrain.setTide(tide);
    physics.settle();
  });
  const viewControls = new ViewControls(element('#view'), {
    onExaggeration: (exaggeration) => {
      state.exaggeration = exaggeration;
      terrain.setExaggeration(exaggeration);
      physics.settle();
    },
    onQualityOverlay: (on) => terrain.setQualityOverlay(on),
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'KeyQ' && !e.repeat) viewControls.toggleQualityOverlay();
  });
  const hud = new Hud(element('#hud'));

  const resize = (): void => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  status.hidden = true;
  overlay.hidden = false;
  const clock = new THREE.Clock();
  let lastHud = -Infinity;
  renderer.setAnimationLoop((time: number) => {
    controller.update(clock.getDelta());
    if (time - lastHud > HUD_INTERVAL_MS) {
      lastHud = time;
      hud.update(manifest, heightfield, {
        x: physics.x,
        z: physics.z,
        tide: state.tide,
        flying: physics.flying,
      });
    }
    renderer.render(scene, camera);
  });
}

/** ``?view=x,z,height,yaw,pitch`` (meters, degrees) starts flying at a fixed view. */
function applyDebugView(params: URLSearchParams, controller: FirstPersonController): void {
  const view = params.get('view')?.split(',').map(Number);
  if (!view || view.length !== 5 || view.some((v) => !Number.isFinite(v))) return;
  const [x, z, height, yaw, pitch] = view as [number, number, number, number, number];
  controller.physics.spawn(x, z);
  controller.physics.toggleFlying();
  controller.physics.feetY += height;
  controller.yaw = (yaw * Math.PI) / 180;
  controller.pitch = (pitch * Math.PI) / 180;
}

start().catch((error: unknown) => {
  const status = document.querySelector<HTMLElement>('#status');
  if (status) {
    status.hidden = false;
    status.textContent = `Could not load the arena: ${error instanceof Error ? error.message : String(error)}`;
  }
  console.error(error);
});
