import { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { api } from '../lib/connection';

/**
 * The small picture of a search hit in a picture's text (2.30, D). In the browser the raw address with the session
 * cookie; in the native apps (token, no cookie) the picture is fetched as a blob. A placeholder icon while it loads or
 * when it cannot be shown.
 */
export function HitThumb({ vaultId, path }: { vaultId: string; path: string }) {
  const [src, setSrc] = useState<string | null>(() => (api.token ? null : api.url(api.rawPath(vaultId, path))));
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!api.token) {
      setSrc(api.url(api.rawPath(vaultId, path)));
      return;
    }
    let live = true;
    let url: string | null = null;
    api.blob(api.rawPath(vaultId, path)).then(
      ({ blob }) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      },
      () => live && setBroken(true),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [vaultId, path]);
  return (
    <span className="hit-thumb" aria-hidden>
      {src && !broken ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} /> : <ImageIcon size={16} />}
    </span>
  );
}
