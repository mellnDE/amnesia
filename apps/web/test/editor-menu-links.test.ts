/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/** 2.18.2 (Q-7): "Auswahl als neue Notiz" links the new note in the vault's link format. */
const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/EditorMenu.tsx'), 'utf8');

describe('extract selection to a new note', () => {
  it('uses the editor link builder instead of a fixed [[…]]', () => {
    const fn = src.slice(src.indexOf('async function extractToNote'), src.indexOf('/** Context menu of the reading view'));
    expect(fn).toContain('commands.replaceSelection(view, fileLinkIn(view.state, target, false));');
    expect(fn).not.toContain('`[[${noteTitle(target)}]]`');
  });
});
