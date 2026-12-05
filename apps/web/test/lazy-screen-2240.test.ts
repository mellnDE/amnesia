import { describe, expect, it, vi } from 'vitest';
import { Suspense, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { lazyScreen } from '../src/lib/lazy-screen';

// R2-P05: screens loaded on first use; once their code is there they render without suspending (React 19 would hold
// a revealed Suspense boundary back for 300 ms – the first vault opened 0.3 s later than before).
const Hello = ({ name }: { name: string }) => createElement('p', null, `Hallo ${name}`);

describe('lazyScreen', () => {
  it('suspends before the code is loaded and renders directly after preload', async () => {
    const load = vi.fn(async () => Hello);
    const { Screen, preload } = lazyScreen(load);
    // Not loaded yet: the boundary's fallback.
    expect(renderToStaticMarkup(createElement(Suspense, { fallback: 'lädt' }, createElement(Screen, { name: 'A' })))).toBe('lädt');
    await preload();
    await preload();
    expect(load).toHaveBeenCalledTimes(1);
    // Loaded: rendered at once, no boundary needed.
    expect(renderToStaticMarkup(createElement(Screen, { name: 'B' }))).toBe('<p>Hallo B</p>');
  });

  it('tries again after a failed fetch', async () => {
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error('offline');
      return Hello;
    });
    const { Screen, preload } = lazyScreen(load);
    await expect(preload()).rejects.toThrow('offline');
    fail = false;
    await preload();
    expect(load).toHaveBeenCalledTimes(2);
    expect(renderToStaticMarkup(createElement(Screen, { name: 'C' }))).toBe('<p>Hallo C</p>');
  });
});
