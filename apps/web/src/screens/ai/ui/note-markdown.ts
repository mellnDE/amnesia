import { applyTextEdit, viewStateEdit } from '@vault/editor';
import { fenced, t } from '@vault/shared';

/**
 * Markdown of a view saved as a note (2.20, "Als Notiz speichern"): heading, where it came from, the block – for a
 * ```vault-ui block with its current state as "state" in the JSON (the note opens as the card left off).
 */
export function blockNoteMarkdown(opts: { kind: 'ui' | 'app'; source: string; title: string; state?: Record<string, unknown>; chat: string; date: string }): string {
  let block = fenced(opts.kind, opts.source);
  if (opts.kind === 'ui' && opts.state && Object.keys(opts.state).length) {
    const e = viewStateEdit(block, 0, opts.state);
    if (e) block = applyTextEdit(block, e);
  }
  const from = opts.chat ? t('Gespeichert aus dem Chat „{chat}“ am {date}.', { chat: opts.chat, date: opts.date }) : t('Gespeichert aus dem Chat am {date}.', { date: opts.date });
  return `# ${opts.title.replace(/\s+/g, ' ').trim()}\n\n${from}\n\n${block}\n`;
}

/** File name of the note: the title without characters a vault path cannot hold. */
export function blockNoteName(title: string, fallback: string): string {
  return (title.replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || fallback).replace(/^\.+/, '');
}

/** The n-th name to try when the note exists: "Titel.md", "Titel 2.md", … */
export const nthNotePath = (path: string, n: number) => (n <= 1 ? path : path.replace(/\.md$/, ` ${n}.md`));
