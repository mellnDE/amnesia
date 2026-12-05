/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * 2.18.3, Q-192: the vault search asks the server after each pause in typing. An answer to an older query that comes
 * late (a slow search with operators) replaced the hits of the newer one. Only the current query sets the hits now.
 */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');

describe('Q-192: search dialog takes only the answer to the current query', () => {
  it('guards hits and busy state by the effect of the query', () => {
    const src = fs.readFileSync(path.join(SRC, 'workspace/Modals.tsx'), 'utf8');
    const effect = src.slice(src.indexOf('function SearchDialog'), src.indexOf('const rows = useMemo(() => searchRows'));
    // 2.19 (P6): searchWithInfo also reports a truncated search.
    expect(effect).toContain('.searchWithInfo(vaultId, q)');
    expect(effect).toMatch(/\.then\(\(r\) => current && \(setHits\(r\.hits\)/);
    expect(effect).toMatch(/\.catch\(\(\) => current && \(setHits\(\[\]\)/);
    expect(effect).toMatch(/\.finally\(\(\) => current && setBusy\(false\)\)/);
    expect(effect).toMatch(/return \(\) => \{\s*current = false;\s*clearTimeout\(t\);/);
    // An emptied query ends a pending "busy" (its answer is ignored now).
    expect(effect).toMatch(/if \(!q\.trim\(\)\) \{\s*setHits\(\[\]\);\s*(?:setTruncated\(false\);\s*)?setBusy\(false\);/);
  });
});
