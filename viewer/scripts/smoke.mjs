// Browser smoke test for the built viewer, run in CI.
//
// Serves dist/ with `vite preview`, loads each view in headless Chromium
// (WebGL2 through SwiftShader), and fails if the page logs an error (three.js
// reports shader compile failures that way) or if terrain doesn't cover a
// reasonable share of the canvas.  Screenshots are written for review.
//
//   npm run build && node scripts/smoke.mjs [output-dir]

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { decode } from 'fast-png';
import { chromium } from 'playwright';

const PORT = 4173;
const BASE = `http://localhost:${PORT}/`;
const OUT = process.argv[2] ?? 'smoke-screenshots';
const BACKGROUND = [0xb7, 0xc8, 0xd4]; // scene background and fog color
const SETTLE_MS = 1500;
const SHOT_TIMEOUT_MS = 120000;

// view = x, z, height above ground, yaw, pitch (meters, degrees); see main.ts.
const VIEWS = [
  { name: 'newport-walk', query: 'arena=newport-fort-adams', minCoverage: 0.1 },
  {
    name: 'newport-overview',
    query: 'arena=newport-fort-adams&view=0,470,120,0,-30',
    minCoverage: 0.5,
  },
  {
    name: 'newport-channel',
    query: 'arena=newport-fort-adams&view=250,-150,3,90,-12',
    minCoverage: 0.1,
  },
  {
    name: 'newport-closeup',
    query: 'arena=newport-fort-adams&view=0,0,0,30,-35',
    minCoverage: 0.3,
  },
  {
    name: 'newport-exaggerated',
    query: 'arena=newport-fort-adams&view=0,470,120,0,-30',
    exaggeration: 4,
    minCoverage: 0.5,
  },
  { name: 'refuge-walk', query: 'arena=point-judith-harbor-of-refuge', minCoverage: 0.1 },
  {
    name: 'refuge-overview',
    query: 'arena=point-judith-harbor-of-refuge&view=0,470,100,0,-25',
    minCoverage: 0.5,
  },
  { name: 'slips-walk', query: 'arena=san-pedro-bay-slips', minCoverage: 0.1 },
  {
    name: 'slips-overview',
    query: 'arena=san-pedro-bay-slips&view=0,470,150,0,-30',
    minCoverage: 0.5,
  },
  // Composed as README hero candidates.
  {
    name: 'hero-slip',
    viewport: { width: 1600, height: 900 },
    query: 'arena=san-pedro-bay-slips&view=0,380,80,0,-24',
    minCoverage: 0.3,
  },
  {
    name: 'hero-newport',
    viewport: { width: 1600, height: 900 },
    query: 'arena=newport-fort-adams&view=450,-150,50,90,-16',
    exaggeration: 3,
    minCoverage: 0.5,
  },
  { name: 'synthetic-walk', query: 'arena=_synthetic', minCoverage: 0.1 },
  {
    name: 'synthetic-overview',
    query: 'arena=_synthetic&view=0,470,150,0,-30',
    minCoverage: 0.5,
  },
];

async function startServer() {
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    stdio: 'inherit',
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(BASE)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  server.kill();
  throw new Error('vite preview did not start');
}

/** Fraction of pixels that differ clearly from the background color. */
function coverage(png) {
  const image = decode(png);
  const { data, channels } = image;
  let covered = 0;
  const total = image.width * image.height;
  for (let i = 0; i < total; i++) {
    const o = i * channels;
    const d =
      Math.abs(data[o] - BACKGROUND[0]) +
      Math.abs(data[o + 1] - BACKGROUND[1]) +
      Math.abs(data[o + 2] - BACKGROUND[2]);
    if (d > 18) covered++;
  }
  return covered / total;
}

async function checkView(browser, view) {
  const page = await browser.newPage({ viewport: view.viewport ?? { width: 960, height: 540 } });
  // Software WebGL makes every page operation slow; Playwright's 30 s default is too tight.
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('console', (msg) => {
    // Warnings are printed but don't fail the run: SwiftShader produces GPU
    // performance warnings that say nothing about the viewer.
    if (msg.type() === 'warning') console.log(`     (warning) ${msg.text()}`);
    if (msg.type() === 'error') errors.push(`console error: ${msg.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(`${BASE}?${view.query}`);
  await page.waitForFunction(
    () => {
      const status = document.querySelector('#status');
      return status && (status.hidden || status.textContent.startsWith('Could not'));
    },
    undefined,
    { timeout: 60000 },
  );
  if (view.exaggeration !== undefined) {
    await page.locator('#exaggeration-input').evaluate((input, value) => {
      input.value = String(value);
      input.dispatchEvent(new Event('input'));
    }, view.exaggeration);
  }
  await page.waitForTimeout(SETTLE_MS);
  const status = await page.locator('#status').textContent();
  // Software WebGL renders slowly, so screenshots get extra time.
  writeFileSync(join(OUT, `${view.name}.png`), await page.screenshot({ timeout: SHOT_TIMEOUT_MS }));
  await page.addStyleTag({
    content: '.panel, #minimap, #overlay, #attribution { display: none !important; }',
  });
  // The canvas fills the viewport.  A page screenshot avoids the element
  // screenshot's wait for a "stable" element, which can time out here.
  const clean = await page.screenshot({ timeout: SHOT_TIMEOUT_MS });
  writeFileSync(join(OUT, `${view.name}-clean.png`), clean);
  const covered = coverage(clean);
  await page.close();

  const problems = [...errors];
  if (status?.startsWith('Could not')) problems.push(status);
  if (covered < view.minCoverage) {
    problems.push(
      `terrain covers ${(covered * 100).toFixed(1)}% of the canvas, expected at least ${view.minCoverage * 100}%`,
    );
  }
  console.log(
    `${problems.length ? 'FAIL' : 'ok  '} ${view.name}: coverage ${(covered * 100).toFixed(1)}%`,
  );
  for (const p of problems) console.log(`     ${p}`);
  return problems.length === 0;
}

mkdirSync(OUT, { recursive: true });
const server = await startServer();
let passed = true;
try {
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  for (const view of VIEWS) {
    try {
      passed = (await checkView(browser, view)) && passed;
    } catch (error) {
      console.log(`FAIL ${view.name}: ${error instanceof Error ? error.message : String(error)}`);
      passed = false;
    }
  }
  await browser.close();
} finally {
  server.kill();
}
process.exit(passed ? 0 : 1);
