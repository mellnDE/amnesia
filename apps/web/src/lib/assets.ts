import { api } from './connection';

/**
 * URLs for vault attachments (images in notes).
 * Browser on the server origin: plain URLs, the session cookie authenticates.
 * Native apps (bearer token): images are fetched with the token and exposed as blob: URLs.
 */
export class AssetUrls {
  private cache = new Map<string, string>();
  private loading = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(private vaultId: string) {}

  get(path: string): string | null {
    const apiPath = api.rawPath(this.vaultId, path);
    if (!api.token) return api.url(apiPath);
    const hit = this.cache.get(path);
    if (hit) return hit;
    if (!this.loading.has(path)) {
      this.loading.add(path);
      api
        .blob(apiPath)
        .then(({ blob }) => {
          this.cache.set(path, URL.createObjectURL(blob));
          for (const l of this.listeners) l();
        })
        .catch(() => {})
        .finally(() => this.loading.delete(path));
    }
    return null;
  }

  /** The vault path of an image URL this class handed out (Q-72: large view and menu of embedded images); null for others. */
  pathOf(src: string): string | null {
    for (const [path, url] of this.cache) if (url === src) return path;
    try {
      const u = new URL(src, location.href);
      const path = u.searchParams.get('path');
      // Exactly the address this vault's pictures have (same server, same route), nothing that only looks like it.
      if (!path || u.href !== new URL(api.url(api.rawPath(this.vaultId, path)), location.href).href) return null;
      return path;
    } catch {
      return null;
    }
  }

  invalidate(path: string) {
    const url = this.cache.get(path);
    if (url) URL.revokeObjectURL(url);
    this.cache.delete(path);
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose() {
    for (const u of this.cache.values()) URL.revokeObjectURL(u);
    this.cache.clear();
    this.listeners.clear();
  }
}
