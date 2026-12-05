/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveVaultSettings } from '@vault/shared';

/** 2.18.2 (Q-7): "[[Wikilinks]] verwenden" can be switched in the vault settings (like Obsidian). */
const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/VaultConfigTabs.tsx'), 'utf8');

describe('vault settings: link format', () => {
  it('has a toggle for files.useWikilinks that saves like the other fields', () => {
    expect(src).toMatch(/<ToggleSetting\s+name=\{tr\('\[\[Wikilinks\]\] verwenden'\)\}[\s\S]*?checked=\{f\.useWikilinks\}\s+onChange=\{\(useWikilinks\) => update\(\{ files: \{ useWikilinks \} \}\)\}\s+disabled=\{readOnly\}/);
  });

  it('the link format describes new links, not only renaming', () => {
    expect(src).not.toContain('Für automatisch geänderte Links beim Umbenennen und Verschieben.');
    expect(src).toContain("tr('Gilt für neue Links: beim Einfügen, Hineinziehen, Umbenennen und Verschieben.')");
  });

  it('wikilinks are on by default (Obsidian default)', () => {
    expect(resolveVaultSettings({}).files.useWikilinks).toBe(true);
    expect(resolveVaultSettings({ files: { useWikilinks: false } } as never).files.useWikilinks).toBe(false);
  });
});
