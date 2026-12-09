import * as THREE from 'three';

import { loadArena, loadIndex } from './bundle/load';
import type { Arena } from './bundle/types';
import { FirstPersonController } from './player/controller';
import { type Ground, PlayerPhysics } from './player/physics';
import { TouchControls } from './player/touch';
import { Heightfield } from './terrain/heightfield';
import { displayHeight } from './terrain/heightRule';
import { HORIZON_COLOR } from './scene/lighting';
import { createSky } from './scene/sky';
import { Terrain } from './terrain/mesh';
import { chooseEntry, mountArenaPicker } from './ui/arenaPicker';
import { Hud } from './ui/hud';
import { Minimap } from './ui/minimap';
import { TideSlider } from './ui/tideSlider';
import { ViewControls } from './ui/viewControls';

const ARENAS_ROOT = 'arenas';
const HUD_INTERVAL_MS = 100;
// Phones report a devicePixelRatio of 3; shading that many pixels costs more
// than the sharpness is worth on a small screen.
const MAX_PIXEL_RATIO = { mouse: 2, touch: 1.5 };

function element<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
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
  const touchFirst = matchMedia('(pointer: coarse)').matches;
  document.body.classList.toggle('touch', touchFirst);
  const status = element<HTMLElement>('#status');
  const params = new URLSearchParams(location.search);
  const index = await loadIndex(ARENAS_ROOT).catch(() => ({ arenas: [] }));
  const entry = chooseEntry(index, params.get('arena'));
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
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO[touchFirst ? 'touch' : 'mouse']),
  );
  const scene = new THREE.Scene();
  scene.background = HORIZON_COLOR;
  scene.add(createSky());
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
  const touch = new TouchControls(canvas, element('#touch'), {
    onActivate: () => {
      document.body.classList.add('touch');
      overlay.hidden = true;
    },
    onToggleFly: () => physics.toggleFlying(),
  });
  element('#settings-toggle').addEventListener('click', () => {
    document.body.classList.toggle('settings-open');
  });
  const controller = new FirstPersonController(
    physics,
    camera,
    canvas,
    (locked) => {
      overlay.hidden = locked;
    },
    touch,
  );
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
    onDetail: (on) => terrain.setDetail(on),
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'KeyQ' && !e.repeat) viewControls.toggleQualityOverlay();
  });
  mountArenaPicker(element('#view'), index, entry);
  const hud = new Hud(element('#hud'));
  const minimap = await Minimap.create(
    element<HTMLCanvasElement>('#minimap'),
    manifest,
    arena.previewUrl,
  );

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
  const timer = new THREE.Timer();
  timer.connect(document); // a hidden tab gives zero delta instead of a jump
  let lastHud = -Infinity;
  renderer.setAnimationLoop((time: number) => {
    timer.update(time);
    controller.update(timer.getDelta());
    if (time - lastHud > HUD_INTERVAL_MS) {
      lastHud = time;
      hud.update(manifest, heightfield, {
        x: physics.x,
        z: physics.z,
        tide: state.tide,
        flying: physics.flying,
      });
    }
    minimap?.update(physics.x, physics.z, controller.yaw);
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
