import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { renderMarkdown } from '@vault/markdown';
import { renderMermaidIn } from '@vault/editor';
import { t, type AiAttachment, type AiSource, type AiSourceNote } from '@vault/shared';
import { openSearchHit } from '../../lib/search-jump';
import { resolveNoteLink } from './note-links';
import { api } from '../../lib/connection';
import { download, openExternal } from '../../lib/util';
import { toastError } from '../../lib/store';
import { copyText } from '../../workspace/EditorMenu';
import { toast } from '../../lib/store';
import { openPreview } from './preview/store';
import { hydrateLinkCards, linkCardsOn } from '../../lib/link-cards';
import { useSettings } from '../../lib/settings';

/** Splits Markdown along safe top-level blank-line boundaries while streaming (never inside fences, math, lists or quotes; R7-A03). */
function splitStreamingBlocks(src: string): string[] {
  const lines = src.split('\n');
  const blocks: string[] = [];
  let cur: string[] = [];
  let fence: { char: string; len: number } | null = null;
  let inMath = false;
  let afterBlank = false;
  const startsBlock = (line: string) =>
    /^(#{1,6}\s|```|~~~|\$\$)/.test(line) || (/^[A-Za-z0-9ÄÖÜäöüß*_`["(]/.test(line) && !/^\s*([-*+]|\d+[.)])\s/.test(line) && !/^\[[^\]]+\]:/.test(line));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!fence && /^\s*\$\$\s*$/.test(line)) {
      inMath = !inMath;
      cur.push(line);
      afterBlank = false;
      continue;
    }
    const fm = !inMath ? /^(`{3,}|~{3,})/.exec(line.trimStart()) : null;
    if (fm) {
      if (!fence) fence = { char: fm[1][0], len: fm[1].length };
      else if (fence.char === fm[1][0] && fm[1].length >= fence.len && line.trim() === fm[1].slice(0, fence.len).padEnd(line.trim().length, fence.char)) fence = null;
    }
    if (!fence && !inMath && line.trim() === '') {
      cur.push(line);
      afterBlank = true;
      continue;
    }
    if (afterBlank && !fence && !inMath && cur.length > 0 && startsBlock(line)) {
      const prevNonBlank = [...cur].reverse().find((l) => l.trim() !== '') ?? '';
      const unsafePrev = /^(\s*([-*+]|\d+[.)]|>)|\s*\|)/.test(prevNonBlank);
      if (!unsafePrev) {
        blocks.push(cur.join('\n').trimEnd());
        cur = [line];
        afterBlank = false;
        continue;
      }
    }
    cur.push(line);
    afterBlank = false;
  }
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

function renderFragment(text: string, cardsWanted: boolean, withLeadingGuard: boolean): string {
  const src = withLeadingGuard && /^\s*---/.test(text) ? `\u200b\n${text}` : text;
  return imagesAsLinks(renderMarkdown(src, { linkHref: () => '#', assetUrl: () => '', readNote: () => null, tagHref: () => '#', linkCards: cardsWanted && linkCardsOn() }));
}

function postProcessFragment(root: HTMLElement, streaming: boolean, sources?: AiSource[], files?: AiAttachment[], notes?: AiSourceNote[]) {
  if (files?.length && !streaming) linkFiles(root, files);
  const known = [...(sources ?? []).flatMap((s) => (s.note ? [s.note] : [])), ...(notes ?? [])];
  if (known.length) linkNotes(root, known);
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (a.dataset.notePath) continue;
    if (a.classList.contains('ai-file-link')) continue;
    const href = a.getAttribute('href') ?? '';
    if (/^(https?:|mailto:)/i.test(href)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else a.removeAttribute('href');
  }
  if (sources?.length) linkCitations(root, sources);
  if (streaming) return;
  const fromSources = new Set((sources ?? []).map((s) => s.url).filter(Boolean));
  hydrateLinkCards(root, { cachedOnly: true, fetchable: (url) => fromSources.has(url) });
  if (root.querySelector('pre > code.language-mermaid')) renderMermaidIn(root);
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.querySelector('.ai-code-copy')) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-code-copy';
    btn.textContent = t('Kopieren');
    btn.setAttribute('aria-label', t('Code kopieren'));
    btn.addEventListener('click', async () => {
      if (await copyText(pre.querySelector('code')?.textContent ?? pre.textContent ?? '')) {
        btn.textContent = t('Kopiert');
        setTimeout(() => (btn.textContent = t('Kopieren')), 1500);
      }
    });
    pre.appendChild(btn);
  }
}

const StreamPrefixBlock = memo(function StreamPrefixBlock({
  html,
  sources,
  notes,
}: {
  html: string;
  sources?: AiSource[];
  notes?: AiSourceNote[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) postProcessFragment(ref.current, true, sources, undefined, notes);
  }, [html, sources, notes]);
  return <div ref={ref} style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: html }} />;
});

/**
 * Markdown of a chat message: the reading view's renderer (sanitised, highlighted code), without vault
 * features. Remote images are not loaded (a prompt could otherwise leak data through image URLs);
 * they are shown as links. Code blocks get a copy button; citations like [1] of a web search link to
 * their source.
 */
export function AiMarkdown({ text, streaming = false, sources, files, notes }: { text: string; streaming?: boolean; sources?: AiSource[]; files?: AiAttachment[]; notes?: AiSourceNote[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const blockCache = useRef<Map<string, string>>(new Map());
  // A web link alone in a paragraph of an answer becomes a card (2.24, same rule as notes; source lists stay links).
  const cardsWanted = useSettings((s) => s.settings.editor.linkPreviews);

  const split = useMemo(() => {
    if (!streaming) return null;
    const parts = splitStreamingBlocks(text);
    if (parts.length <= 1) return null;
    const cache = blockCache.current;
    const cardFlag = cardsWanted && linkCardsOn() ? '1' : '0';
    const prefixHtmls = parts.slice(0, -1).map((part, idx) => {
      const key = `${cardFlag}:${idx === 0 ? 1 : 0}:${part}`;
      let cached = cache.get(key);
      if (cached === undefined) {
        if (cache.size > 240) cache.clear();
        cached = renderFragment(part, cardsWanted, idx === 0);
        cache.set(key, cached);
      }
      return cached;
    });
    const tail = parts[parts.length - 1];
    let tailHtml = renderFragment(tail, cardsWanted, false);
    const caret = '<span class="ai-caret" aria-hidden="true"></span>';
    const m = /<\/(p|li|h[1-6]|td)>(\s*<\/(ul|ol|tr|tbody|table)>)*\s*$/.exec(tailHtml);
    tailHtml = m ? tailHtml.slice(0, m.index) + caret + tailHtml.slice(m.index) : tailHtml + caret;
    return { prefixHtmls, tailHtml };
  }, [text, streaming, cardsWanted]);

  const fullHtml = useMemo(() => {
    if (split) return '';
    let out = renderFragment(text, cardsWanted, true);
    if (streaming) {
      const caret = '<span class="ai-caret" aria-hidden="true"></span>';
      const m = /<\/(p|li|h[1-6]|td)>(\s*<\/(ul|ol|tr|tbody|table)>)*\s*$/.exec(out);
      out = m ? out.slice(0, m.index) + caret + out.slice(m.index) : out + caret;
    }
    return out;
  }, [text, streaming, cardsWanted, split]);

  useLayoutEffect(() => {
    const target = split ? tailRef.current : ref.current;
    if (!target) return;
    postProcessFragment(target, streaming, sources, files, notes);
  }, [split, fullHtml, streaming, sources, files, notes]);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    // A note of the vaults (citation [n] or [[link]], 2.19): opened at the found place.
    if (a.dataset.notePath && a.dataset.noteVault) {
      openSearchHit(a.dataset.noteVault, a.dataset.notePath, a.dataset.noteSnippet || null);
      return;
    }
    if (a.dataset.file) {
      // A file of the chat (2.23): the preview (its head has the download).
      const f = files?.find((x) => x.id === a.dataset.file);
      if (f) openPreview({ source: 'file', id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind });
      else void download(api.aiFilePath(a.dataset.file), a.dataset.name ?? 'datei').catch(toastError);
      return;
    }
    const href = a.getAttribute('href');
    if (href && /^(https?:|mailto:)/i.test(href)) openExternal(href);
    else if (href) toast(t('Link kann nicht geöffnet werden'), 'info');
  };

  if (split) {
    return (
      <div ref={ref} className="markdown-body ai-markdown" onClick={onClick}>
        {split.prefixHtmls.map((h, i) => (
          <StreamPrefixBlock key={i} html={h} sources={sources} notes={notes} />
        ))}
        <div ref={tailRef} style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: split.tailHtml }} />
      </div>
    );
  }

  return <div ref={ref} className="markdown-body ai-markdown" dangerouslySetInnerHTML={{ __html: fullHtml }} onClick={onClick} />;
}

/**
 * Replaces images with links *before* the HTML reaches the page: an <img> in the live DOM starts loading at
 * once, so a prompt-injected answer could leak data through the image URL. Template content is inert.
 */
function imagesAsLinks(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  for (const img of tpl.content.querySelectorAll('img')) {
    const a = document.createElement('a');
    a.href = img.getAttribute('src') || '#';
    a.textContent = `🖼 ${img.getAttribute('alt') || t('Bild')}`;
    img.replaceWith(a);
  }
  return tpl.innerHTML;
}

/** Turns "[1]" in the text (not in code or links) into a small link to source 1. */
function linkCitations(root: HTMLElement, sources: AiSource[]) {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (/\[\d{1,2}\]/.test(n.nodeValue ?? '') && !n.parentElement?.closest('code, pre, a, .ai-cite') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const parts = (node.nodeValue ?? '').split(/(\[\d{1,2}\])/);
    const frag = document.createDocumentFragment();
    for (const part of parts) {
      const m = /^\[(\d{1,2})\]$/.exec(part);
      const src = m ? byN.get(Number(m[1])) : undefined;
      if (!src) {
        if (part) frag.appendChild(document.createTextNode(part));
        continue;
      }
      const a = document.createElement('a');
      a.className = 'ai-cite';
      a.href = src.url || '#';
      a.textContent = String(src.n);
      a.title = src.note ? `${src.title} – ${src.note.vaultName}/${src.note.path}` : `${src.title} – ${src.url}`;
      a.setAttribute('aria-label', t('Quelle {n}: {title}', { n: src.n, title: src.title }));
      if (src.note) noteData(a, src.note, 'ai-cite is-note');
      frag.appendChild(a);
    }
    node.replaceWith(frag);
  }
}

/** Makes a link open a note of the vaults (handled by the click above). */
function noteData(a: HTMLAnchorElement, n: AiSourceNote, className: string) {
  a.className = className;
  a.href = '#';
  a.dataset.noteVault = n.vaultId;
  a.dataset.notePath = n.path;
  if (n.snippet) a.dataset.noteSnippet = n.snippet;
}

/** Wikilinks of the answer (`a.internal-link[data-href]`) that name a known note: they open it. */
function linkNotes(root: HTMLElement, known: AiSourceNote[]) {
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a.internal-link[data-href]')) {
    const hit = resolveNoteLink(a.dataset.href ?? '', known);
    if (!hit) continue;
    noteData(a, hit, 'ai-note-link');
    a.title = t('{path} in „{vault}“ öffnen', { path: hit.path, vault: hit.vaultName });
  }
}

/** The name a link points to (last part of its address: "sandbox:/mnt/data/x.csv", "dateien/x.csv", "x.csv"). */
function linkName(href: string): string {
  const last = href.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function fileLink(a: HTMLAnchorElement, f: AiAttachment) {
  a.className = 'ai-file-link';
  a.href = '#';
  a.dataset.file = f.id;
  a.dataset.name = f.name;
  a.title = t('Vorschau: {name}', { name: f.name });
}

/**
 * Names of the chat's files in an answer become links that open their preview (2.23; before: download): links to them (any address ending in the name),
 * inline code that is just the name, and the name in plain text. Code blocks stay as they are.
 */
function linkFiles(root: HTMLElement, files: AiAttachment[]) {
  const byName = new Map<string, AiAttachment>();
  // The newest file of a name wins (a later run made it again).
  for (const f of files) byName.set(f.name.toLowerCase(), f);
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a')) {
    if (a.classList.contains('ai-cite')) continue;
    const f = byName.get(linkName(a.getAttribute('href') ?? '').toLowerCase()) ?? byName.get((a.textContent ?? '').trim().toLowerCase());
    if (f) fileLink(a, f);
  }
  for (const code of root.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue;
    const f = byName.get(linkName((code.textContent ?? '').trim()).toLowerCase());
    if (!f) continue;
    const a = document.createElement('a');
    fileLink(a, f);
    code.replaceWith(a);
    a.appendChild(code);
  }
  const names = [...byName.values()].map((f) => f.name).sort((x, y) => y.length - x.length);
  if (!names.length) return;
  const re = new RegExp(`(?<![\\w.-])(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`, 'gi');
  // A global expression keeps its position between calls: the check uses its own.
  const hit = new RegExp(re.source, 'i');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeValue && hit.test(n.nodeValue) && !n.parentElement?.closest('code, pre, a') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const frag = document.createDocumentFragment();
    let last = 0;
    const text = node.nodeValue ?? '';
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const a = document.createElement('a');
      fileLink(a, byName.get(m[1].toLowerCase())!);
      a.textContent = m[1];
      frag.appendChild(a);
      last = m.index + m[1].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}
