import { useEffect, useState } from 'react';
import type * as Y from 'yjs';
import { applyTextOps, textDiffOps, t } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { useWorkspace } from '../store';
import { BaseView } from './BaseView';

/** Replaces the body of the ```base block that currently contains `oldSource`. */
export function replaceBaseBlock(text: Y.Text, oldSource: string, newSource: string) {
  const before = text.toString();
  const re = /^(```|~~~)base[ \t]*\n([\s\S]*?)\n?^\1[ \t]*$/gm;
  for (const m of before.matchAll(re)) {
    if (m[2] !== oldSource && m[2] !== oldSource.replace(/\n$/, '')) continue;
    const start = m.index! + m[0].indexOf('\n') + 1;
    const after = before.slice(0, start) + newSource.replace(/\n$/, '') + before.slice(start + m[2].length);
    text.doc!.transact(() => applyTextOps(text, textDiffOps(before, after)));
    return;
  }
}

/**
 * A base shown inside a note: either a ```base code block (definition inside the note) or an
 * embedded .base file (![[Name.base#View]]). `this` refers to the note.
 */
export function EmbeddedBase({ notePath, source, path, view, text, readOnly }: { notePath: string; source?: string; path?: string; view?: string; text: Y.Text | null; readOnly: boolean }) {
  const vaultId = useWorkspace((s) => s.vault.id);
  const resolver = useWorkspace((s) => s.resolver);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const basePath = path ? (resolver(path, notePath) ?? null) : null;
  const [fileSource, setFileSource] = useState<string | null>(null);

  useEffect(() => {
    if (!basePath) return;
    let alive = true;
    api
      .readText(vaultId, basePath)
      .then((t) => alive && setFileSource(t))
      .catch(() => alive && setFileSource(null));
    return () => {
      alive = false;
    };
  }, [vaultId, basePath, contentVersion]);

  if (path && !basePath) return <div className="base-embed-missing faint">{t('Base „{path}“ nicht gefunden', { path })}</div>;
  // Obsidian reads code blocks with tabs as 4 spaces.
  const src = source !== undefined ? source.replace(/^(\t+)/gm, (m) => '    '.repeat(m.length)) : fileSource;
  if (src === null || src === undefined) return <div className="base-embed-missing faint">{t('Base wird geladen …')}</div>;

  const onChange = readOnly
    ? null
    : source !== undefined
      ? text
        ? (next: string) => replaceBaseBlock(text, source, next)
        : null
      : (next: string) => {
          setFileSource(next);
          api.writeText(vaultId, basePath!, next).catch(toastError);
        };
  return <BaseView source={src} onSourceChange={onChange} thisPath={notePath} basePath={basePath} viewName={view} embedded stateKey={`${vaultId}:${notePath}:${basePath ?? 'inline'}`} />;
}
