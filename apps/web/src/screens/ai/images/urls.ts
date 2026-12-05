import { useEffect, useState } from 'react';
import { api } from '../../../lib/connection';

/** Loads an attachment image with the session (also for the apps with a bearer token). */
const imageCache = new Map<string, Promise<string>>();
export function useAttachmentUrl(id: string): string | null {
  return useBlobUrl(id ? api.aiFilePath(id) : '');
}

/** Any picture behind the API (AI files, files of a vault) as an object URL, cached by its path. */
export function useBlobUrl(path: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    // Another picture: the old one does not stay on screen while the new one loads (or fails).
    setUrl(null);
    if (!path) return;
    let alive = true;
    let p = imageCache.get(path);
    if (!p) {
      p = api.blob(path).then(({ blob }) => URL.createObjectURL(blob));
      imageCache.set(path, p);
      p.catch(() => imageCache.delete(path));
    }
    p.then((u) => alive && setUrl(u)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [path]);
  return url;
}

/** Forgets a cached picture (deleted, or the vault file changed). */
export function forgetBlob(path: string) {
  const p = imageCache.get(path);
  imageCache.delete(path);
  // The object URL goes too (a little later: a picture still shown keeps its frame until it is replaced).
  p?.then((u) => setTimeout(() => URL.revokeObjectURL(u), 10_000)).catch(() => undefined);
}
