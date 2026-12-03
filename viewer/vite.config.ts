/// <reference types="vitest/config" />
import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// Arena bundles live in ../arenas (committed, shared with the pipeline).
// Serve them at /arenas in dev and copy them into the build output, instead
// of symlinking, which is unreliable when the repo is on a Windows filesystem.
const ARENAS_DIR = fileURLToPath(new URL('../arenas', import.meta.url));

const MIME: Record<string, string> = {
  '.json': 'application/json',
  '.png': 'image/png',
};

function arenasPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'walkable-bathymetry:arenas',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/arenas', (req, res, next) => {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        const file = normalize(join(ARENAS_DIR, urlPath));
        if (!file.startsWith(ARENAS_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (existsSync(ARENAS_DIR)) {
        cpSync(ARENAS_DIR, join(outDir, 'arenas'), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [arenasPlugin()],
  test: {
    passWithNoTests: true,
  },
});
