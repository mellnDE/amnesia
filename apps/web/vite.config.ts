import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const target = process.env.VAULT_SERVER ?? 'http://localhost:5141';

/**
 * KaTeX's stylesheet lists woff2, woff and ttf for every font; browsers that run the app all take woff2. Without the
 * other two the build carries ~800 kB less (web, Docker image, native apps); formulas look the same (2.19).
 */
const katexWoff2Only = {
  name: 'katex-woff2-only',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!/[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css$/.test(id)) return null;
    return code.replace(/,\s*url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g, '');
  },
};

/**
 * The server sends the client compressed (W1-05, 2.24): next to every text file of the build a .br and a .gz
 * (fastify-static `preCompressed` picks by Accept-Encoding) – 4.8 MB of JS go out as ~1.2 MB. Not for the native apps,
 * which load from disk.
 */
const preCompress = {
  name: 'vault-pre-compress',
  apply: 'build' as const,
  writeBundle(options: { dir?: string }) {
    if (process.env.VITE_NATIVE || !options.dir) return;
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const file of walk(options.dir)) {
      if (!/\.(?:js|mjs|css|html|svg|json|wasm|txt|webmanifest)$/.test(file)) continue;
      const data = fs.readFileSync(file);
      if (data.length < 1024) continue;
      fs.writeFileSync(file + '.br', zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }));
      fs.writeFileSync(file + '.gz', zlib.gzipSync(data, { level: 9 }));
    }
  },
};

export default defineConfig({
  plugins: [react(), katexWoff2Only, preCompress],
  // Relative base so the same build works when bundled into the native (Tauri) apps.
  base: './',
  server: {
    port: 5173,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/sync': { target: target.replace(/^http/, 'ws'), ws: true },
      '/live': { target: target.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    outDir: 'dist',
    // No source maps by default (W1-08: they gave away the whole client source, and 7.5 MB of the image each);
    // `VAULT_SOURCEMAP=1 npm run build` makes them for debugging (the server never serves .map files).
    sourcemap: process.env.VAULT_SOURCEMAP ? true : false,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/zustand/')) return 'vendor-react';
          return undefined;
        },
      },
    },
  },
});
