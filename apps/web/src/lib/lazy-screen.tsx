import { lazy, useState, type ComponentType } from 'react';

/**
 * A screen loaded on first use (R2-P05, W1-06) that does not suspend once its code is there.
 *
 * React 19 shows the content of a Suspense boundary that fell back at the earliest 300 ms later ("throttling"), so a
 * plain `lazy()` screen cost every first open 300 ms even with its chunk already fetched. `preload` fetches the code
 * (in idle time after the start screen); a screen mounted after that renders the component directly. The choice is
 * made once per mount, so a screen never switches between the two (which would remount it).
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const preload = () =>
    (pending ??= load().then(
      (c) => (loaded = c),
      (e) => {
        // A failed fetch (offline, new build) may be tried again later.
        pending = null;
        throw e;
      },
    ));
  const Lazy = lazy(() => preload().then((c) => ({ default: c })));
  function Screen(props: P) {
    const [Comp] = useState<ComponentType<P>>(() => loaded ?? (Lazy as unknown as ComponentType<P>));
    return <Comp {...props} />;
  }
  return { Screen, preload };
}
