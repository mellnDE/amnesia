import { strToU8, zipSync, type Zippable } from 'fflate';

/** 2.36 B: a module ZIP for the tests (module.json + index.html + whatever else is given). */
export function moduleZip(manifest: Record<string, unknown>, files: Record<string, string> = {}, wrap?: string): Buffer {
  const m = { id: 'dash', version: '1.0.0', apiVersion: 1, name: 'Dashboard', icon: 'layout-dashboard', frontend: 'index.html', ...manifest };
  const all: Record<string, string> = { 'module.json': JSON.stringify(m), 'index.html': '<!doctype html><html><head><title>x</title></head><body>hi<script src="main.js"></script></body></html>', 'main.js': 'console.log(1)', ...files };
  const tree: Zippable = {};
  for (const [p, c] of Object.entries(all)) tree[wrap ? `${wrap}/${p}` : p] = strToU8(c);
  return Buffer.from(zipSync(tree));
}

/** Confirms the module's current upload (its revision, V-04/S-237) with further fields of the patch. */
export async function confirmModule(admin: { get: (u: string) => Promise<{ body: any }>; patch: (u: string, b: unknown) => Promise<{ status: number; body: any }> }, id: string, extra: Record<string, unknown> = {}) {
  const m = (await admin.get('/admin/modules')).body.modules.find((x: { id: string }) => x.id === id);
  return admin.patch(`/admin/modules/${id}`, { confirm: true, revision: m?.revision ?? '0000000000000000', ...extra });
}
