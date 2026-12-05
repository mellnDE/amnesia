import { test as base, type BrowserContext } from '@playwright/test';

export * from '@playwright/test';

/**
 * Browser contexts a spec opens itself (browser.newContext / browser.newPage in beforeAll) and never closes stayed open
 * for the rest of the worker. In the serial full run (2.25.1) six pages of earlier specs kept rendering next to the
 * current test – a key took 300 ms – and kept recording traces until the disk was full (ENOSPC). When the worker moves
 * on to the next file, the contexts the file before left open are closed. Contexts of the current file stay untouched:
 * only those seen after a test of an earlier file are closed.
 */
const left = { file: '', contexts: new Set<BrowserContext>() };

export const test = base.extend<{ closeLeftContexts: void }>({
  closeLeftContexts: [
    async ({ browser }, use, testInfo) => {
      if (testInfo.file !== left.file) {
        for (const c of left.contexts) await c.close().catch(() => {});
        left.contexts.clear();
        left.file = testInfo.file;
      }
      await use();
      for (const c of browser.contexts()) left.contexts.add(c);
    },
    { auto: true },
  ],
});
