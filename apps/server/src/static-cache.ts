import path from 'node:path';

/**
 * Caching and what is served of the built web client (W1-05, W1-08; 2.24).
 * - Files in `assets/` carry a content hash in their name (Vite): they never change, so browsers keep them a year
 *   without asking again (`immutable`). Everything else (index.html, manifest, icons) is checked on every load.
 * - Source maps are not served (they hold the whole client source with comments), even if a build made them.
 */
export function staticCacheControl(file: string): string {
  const name = path.basename(file).replace(/\.(?:br|gz)$/, '');
  const inAssets = file.split(/[\\/]/).includes('assets');
  return inAssets && /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

/** Whether a path of the web client may be served at all (no source maps). */
export function staticAllowed(pathName: string): boolean {
  return !/\.map$/i.test(pathName.split('?')[0]!);
}
