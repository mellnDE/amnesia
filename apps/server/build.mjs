import { build } from 'esbuild';

// Bundles the server (incl. workspace packages) into a single ESM file.
// Native / heavy packages stay external and are installed from package.json.
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: ['@node-rs/argon2', 'playwright-core', 'chokidar', 'fsevents', 'sharp', 'sherpa-onnx-node'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

// Worker of the export's formulas (2.19, services/export-math.ts): next to server.js.
await build({
  entryPoints: ['src/services/math-worker.ts'],
  outfile: 'dist/math-worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

// Worker of the server-side base views (2.24, services/bases-runner.ts): next to server.js.
await build({
  entryPoints: ['src/services/bases-worker.ts'],
  outfile: 'dist/bases-worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

// Worker of the file conversions (2.24, F1-01, services/ai/file-preview.ts): Office/csv previews, PDF text and
// thumbnails run in worker threads with time and heap limits. Next to server.js.
await build({
  entryPoints: ['src/services/ai/preview-worker.ts'],
  outfile: 'dist/preview-worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: ['sharp'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

// Worker of the export's Markdown rendering (2.24, R2-P02, services/export-render.ts): large notes render off the
// event loop with time and heap limits. Next to server.js.
await build({
  entryPoints: ['src/services/export-worker.ts'],
  outfile: 'dist/export-worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});
