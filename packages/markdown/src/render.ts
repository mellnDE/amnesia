import { remarkParagraphLines, splitLongParagraphs } from './long-paragraphs.js';
import { unified, type Plugin } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import rehypeStringify from 'rehype-stringify';
import { toString as mdToString } from 'mdast-util-to-string';
import { findAndReplace, visit } from './tree-walk.js';
import { remarkGfmAutolinkPerBlock, remarkRehypeLinear } from './pipeline-patches.js';
import type { Root, Blockquote, Paragraph, Text, PhrasingContent, RootContent } from 'mdast';
import type { Root as HastRoot } from 'hast';
import { basename, extname, isMarkdown, noteTitle, t } from '@vault/shared';
import { BLOCK_ID_RE, WIKILINK_RE, TAG_RE, atxHeading, extractSection, imageAltFromHref, parseImageSize, parseWikiLink, slugifyHeading, vaultHref, type LinkResolver } from './links.js';
import { splitFrontmatter } from './metadata.js';
import { HIGHLIGHT_RE, highlightColorOf } from './highlights.js';
import { cutMath, rehypeMathLeftovers, remarkMathRestore, renderMathInHast, type MathJob } from './math.js';
import { mediaEmbed, mediaSrc, type MediaEmbed } from './media.js';
import { remarkLinkCards } from './link-cards.js';
import { SVG_ATTRIBUTES, SVG_TAGS, cleanInlineSvg } from './inline-svg.js';

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'];
export const HEADING_ID_PREFIX = 'user-content-';

export interface RenderOptions {
  /** Vault path of the note being rendered (for relative link resolution). */
  path?: string;
  resolve?: LinkResolver;
  /** href for an internal link. `path` is null for unresolved (dangling) links. */
  linkHref?: (path: string | null, target: string, heading?: string) => string;
  /** URL under which a vault file (image, pdf, …) can be loaded. */
  assetUrl?: (path: string) => string;
  /** Returns the markdown of a note for ![[Note]] transclusion. */
  readNote?: (path: string) => string | null;
  /** Embedded PDF, audio and video as plain links to the file (export: no empty players or frames). */
  mediaLinks?: boolean;
  /** A note read-locked for this session: its embed shows a notice, never its text (Q-13). */
  isLocked?: (path: string) => boolean;
  /** href for a #tag. */
  tagHref?: (tag: string) => string;
  /** A link into another vault ([[Vault:Note]]): not dangling, though it does not resolve here. */
  isVaultLink?: (target: string) => boolean;
  /**
   * Collects the formulas instead of rendering them (the export renders them in a worker with a time and memory
   * limit, 2.19): their place in the HTML is the job's marker.
   */
  mathJobs?: MathJob[];
  /**
   * A web link alone on a line becomes a link card placeholder `<div class="link-preview" data-url>` with the link
   * inside (2.24; reading view and AI answers, the app draws the card). Never in embedded notes.
   */
  linkCards?: boolean;
}

/** Options of the inner renders (embedded notes); never from outside – an embed's HTML skips the id prefix. */
interface InternalOptions extends RenderOptions {
  /** Transclusion depth guard (> 0: an embedded note). */
  depth?: number;
  /** Transclusions left for the whole render (shared by all levels). */
  embedBudget?: { left: number };
  /** Number of source lines before the body (frontmatter), for task line numbers. */
  lineOffset?: number;
  /** The notes and sections embedding this one (`path` or `path#heading`, the note rendered first included): cycles. */
  embedChain?: string[];
}

const MAX_EMBED_DEPTH = 3;
/** Note transclusions per render in total: depth alone still allows n³ renders (a note embedding many notes that embed many …). */
const MAX_EMBEDS = 200;

function defaultLinkHref(path: string | null, target: string, heading?: string): string {
  const base = path ?? target;
  return `#/note/${encodeURIComponent(base)}${heading ? '#' + HEADING_ID_PREFIX + slugifyHeading(heading) : ''}`;
}

function el(tag: string, props: Record<string, unknown>, children: PhrasingContent[] | RootContent[]): any {
  return { type: 'vaultElement', data: { hName: tag, hProperties: props }, children };
}

/** Placeholder of an embedded base (the app mounts the live base into it). */
function baseEmbed(path: string, view?: string): any {
  return el('span', { className: ['base-embed'], dataPath: path, ...(view ? { dataView: view } : {}) }, [
    el('span', { className: ['base-embed-fallback'] }, [{ type: 'text', value: t('Base: {name}', { name: noteTitle(path) + (view ? ' › ' + view : '') }) }]),
  ]);
}

/** A note or one of its sections in the chain of embeds around a render. */
const embedKey = (path: string, heading?: string) => (heading ? `${path}#${heading}` : path);

/** Embed of a read-locked note: its name and a notice, nothing of its text (Q-13). */
function lockedEmbed(path: string, href: string): any {
  const title = `<a class="embed-title internal-link" data-href="${escapeAttr(path)}" href="${escapeAttr(href)}">${escapeHtml(noteTitle(path))}</a>`;
  const notice = `<p class="embed-missing">${escapeHtml(t('„{note}“ ist kennwortgeschützt – zum Anzeigen entsperren.', { note: noteTitle(path) }))}</p>`;
  return { type: 'html', value: `<div class="embed-note is-locked" data-path="${escapeAttr(path)}">${title}${notice}</div>`, data: { embedBlock: true } };
}

/** A Markdown link target with %XX decoded (kept as written when malformed). */
function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/**
 * The rest of a callout's title line when it holds a formula: the nodes after the head text up to the first line
 * break, taken out of the paragraph (the head stays, emptied). Without a formula nothing changes.
 */
function calloutTitleRest(first: Paragraph): PhrasingContent[] {
  const kids = first.children as any[];
  let k = 1;
  for (; k < kids.length; k++) if (kids[k].type === 'break' || (kids[k].type === 'text' && kids[k].value.includes('\n'))) break;
  const line = kids.slice(1, k);
  if (!line.some((c) => c.type === 'inlineMath')) return [];
  const tail = kids[k];
  if (tail?.type === 'text') {
    const nl = tail.value.indexOf('\n');
    if (nl > 0) line.push({ type: 'text', value: tail.value.slice(0, nl) });
    tail.value = tail.value.slice(nl + 1);
    kids.splice(1, k - 1 + (tail.value ? 0 : 1));
  } else kids.splice(1, k - 1 + (tail ? 1 : 0));
  return line;
}

const remarkVault: Plugin<[InternalOptions], Root> = (opts) => (tree) => {
  const resolve = opts.resolve ?? (() => null);
  const linkHref = opts.linkHref ?? defaultLinkHref;
  const depth = opts.depth ?? 0;

  // Tasks with any status character (`- [/]`, `- [-]`), like Obsidian: everything but a space counts as done; the
  // character is kept as data-task (for styles).
  visit(tree, 'listItem', (node: any) => {
    if (typeof node.checked === 'boolean') return;
    const first = node.children[0];
    const text = first?.type === 'paragraph' ? first.children[0] : null;
    const m = text?.type === 'text' ? /^\[([^\]\s])\](?:[ \t]+|$)/.exec(text.value) : null;
    if (!m) return;
    text.value = text.value.slice(m[0].length);
    node.checked = true;
    node.data = { ...(node.data ?? {}), hProperties: { ...(node.data?.hProperties ?? {}), dataTask: m[1] } };
  });

  // Task items remember their source line, so reading view can toggle the checkbox in the note.
  visit(tree, 'listItem', (node: any) => {
    if (typeof node.checked !== 'boolean' || !node.position) return;
    node.data = { ...(node.data ?? {}), hProperties: { ...(node.data?.hProperties ?? {}), dataLine: node.position.start.line - 1 + (opts.lineOffset ?? 0) } };
  });

  // ```base code blocks become placeholders that the app replaces with a live base view.
  visit(tree, 'code', (node: any, index, parent: any) => {
    if (node.lang !== 'base' || !parent || index === undefined) return;
    parent.children[index] = el('div', { className: ['base-embed'], dataBase: node.value }, [el('p', { className: ['base-embed-fallback'] }, [{ type: 'text', value: t('Base (eingebettet)') }]) as any]);
  });

  // Callouts: > [!type] Title
  visit(tree, 'blockquote', (node: Blockquote) => {
    const first = node.children[0] as Paragraph | undefined;
    if (!first || first.type !== 'paragraph') return;
    const head = first.children[0] as Text | undefined;
    if (!head || head.type !== 'text') return;
    const m = /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)\n?/.exec(head.value);
    if (!m) return;
    const type = m[1].toLowerCase();
    head.value = head.value.slice(m[0].length);
    // A formula in the title (`> [!note] Titel $x^2$`, 2.19): the title line goes on after the text node – its
    // nodes up to the line break belong to the title, like in Obsidian.
    const titleMore = !m[0].endsWith('\n') && head.value === '' ? calloutTitleRest(first) : [];
    const titleText = m[3] || (titleMore.length ? '' : type.charAt(0).toUpperCase() + type.slice(1));
    const rest = head.value === '' && first.children.length === 1 ? node.children.slice(1) : node.children;
    if (head.value === '' && first.children.length > 1) first.children.shift();
    node.data = { hName: m[2] ? 'details' : 'div', hProperties: { className: ['callout'], dataCallout: type, ...(m[2] === '+' ? { open: true } : {}) } };
    node.children = [
      el(m[2] ? 'summary' : 'div', { className: ['callout-title'] }, [...(titleText ? [{ type: 'text', value: titleText }] : []), ...titleMore] as any),
      el('div', { className: ['callout-content'] }, rest as RootContent[]),
    ] as any;
  });

  // Reference links and images (`[x][r]`, `[r]`, `![x][r]` with `[r]: Ziel.md`) become plain links and images with the
  // definition's target, so they resolve into the vault like inline ones below (Q-140: they opened a browser tab).
  const definitions = new Map<string, { url: string; title?: string | null }>();
  visit(tree, 'definition', (d: any) => {
    // The first definition of a label counts (CommonMark).
    if (!definitions.has(d.identifier)) definitions.set(d.identifier, d);
  });
  if (definitions.size)
    visit(tree, (n: any) => n.type === 'linkReference' || n.type === 'imageReference', (node: any) => {
      const d = definitions.get(node.identifier);
      if (!d) return;
      const { identifier: _i, label: _l, referenceType: _r, ...rest } = node;
      for (const k of Object.keys(node)) delete node[k];
      Object.assign(node, rest, { type: rest.type === 'linkReference' ? 'link' : 'image', url: d.url, title: d.title ?? null });
    });

  // Markdown images: ![](Anhänge/x%20y.png) points into the vault like a wikilink embed (relative or shortest
  // path, URL-encoded), and ![Alt|300](…) / ![|300x200](…) set the size like in Obsidian.
  visit(tree, 'image', (node: any) => {
    const size = parseImageSize(node.alt, true);
    if (size) {
      // Only a size (`![300](x.png)`, no pipe): the file name is the alt text (Q-179).
      node.alt = size.alt ?? (String(node.alt).includes('|') ? '' : imageAltFromHref(node.url ?? ''));
      node.data = { ...(node.data ?? {}), hProperties: { ...(node.data?.hProperties ?? {}), width: String(size.width), ...(size.height ? { height: String(size.height) } : {}) } };
    }
    const url: string = node.url ?? '';
    if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || url.startsWith('//')) return;
    const hash = url.indexOf('#');
    const path = decodeHref(hash >= 0 ? url.slice(0, hash) : url);
    const resolved = resolve(path, opts.path);
    // ![](x.base#View): an embedded base, like ![[x.base#View]] (vault setting "Markdown links").
    if (resolved && extname(resolved) === 'base') {
      const base = baseEmbed(resolved, hash >= 0 ? decodeHref(url.slice(hash + 1)).trim() || undefined : undefined);
      Object.assign(node, { type: base.type, data: base.data, children: base.children });
      return;
    }
    if (!resolved || !opts.assetUrl || !IMAGE_EXTENSIONS.includes(extname(resolved))) return;
    node.url = opts.assetUrl(resolved);
    const hp = node.data?.hProperties ?? {};
    node.data = { ...(node.data ?? {}), hProperties: { ...hp, className: ['embed-image'] } };
  });

  // Markdown links into the vault ([x](Ziel%20neu.md#Teil), [x](<Ziel neu.md>), [x](#Teil)) are internal links like
  // wikilinks (resolved, dangling ones dimmed); only where links resolve (reading view, export – not the chat).
  if (opts.resolve)
    visit(tree, 'link', (node: any) => {
      const href = vaultHref(node.url ?? '');
      if (!href) return;
      const resolved = href.target ? resolve(href.target, opts.path) : (opts.path ?? null);
      const props = {
        href: linkHref(resolved, href.target, href.heading),
        className: resolved ? ['internal-link'] : ['internal-link', 'is-unresolved'],
        dataHref: resolved ?? href.target,
        ...(href.heading ? { dataHeading: href.heading } : {}),
      };
      node.url = props.href;
      node.data = { ...(node.data ?? {}), hProperties: { ...(node.data?.hProperties ?? {}), ...props } };
    });

  // Block ids (" ^id" at the end of a paragraph or list item) are hidden and become the block's anchor, like in
  // Obsidian; "^id" alone on a line names the block above it.
  visit(tree, 'paragraph', (node: any, index, parent: any) => {
    const last = node.children[node.children.length - 1];
    if (!last || last.type !== 'text') return;
    const m = BLOCK_ID_RE.exec(last.value);
    if (!m) return;
    const id = '^' + m[1];
    last.value = last.value.slice(0, m.index);
    const alone = node.children.length === 1 && !last.value.trim();
    // The anchor goes on the list item / the block above (a lone "^id" paragraph disappears).
    let host: any = parent?.type === 'listItem' ? parent : node;
    if (alone && parent && index !== undefined) {
      host = parent.type === 'listItem' ? parent : index > 0 ? parent.children[index - 1] : null;
      if (parent.type !== 'listItem') {
        parent.children.splice(index, 1);
        if (host) host.data = { ...(host.data ?? {}), hProperties: { ...(host.data?.hProperties ?? {}), id } };
        return index;
      }
      node.children = [];
    }
    if (host) host.data = { ...(host.data ?? {}), hProperties: { ...(host.data?.hProperties ?? {}), id } };
    return undefined;
  });

  // Heading anchors
  visit(tree, 'heading', (node) => {
    node.data = { ...(node.data ?? {}), hProperties: { id: slugifyHeading(mdToString(node)) } };
  });

  /** ![[Note]], ![[Note#Teil]], ![[Note#^id]] as a block (like Obsidian: only the section, the heading is its title). */
  const noteEmbed = (src: string, resolved: string, target: string, heading?: string): any => {
    const href = escapeAttr(linkHref(resolved, target, heading));
    const open = `<a class="embed-link internal-link" data-href="${escapeAttr(resolved)}"${heading ? ` data-heading="${escapeAttr(heading)}"` : ''} href="${href}" title="${escapeAttr(t('Notiz öffnen'))}" aria-label="${escapeAttr(t('Notiz öffnen'))}">↗</a>`;
    let body: string;
    let title = '';
    if (heading) {
      const section = extractSection(src, heading);
      body =
        section === null
          ? `<p class="embed-missing">${escapeHtml(t('Abschnitt „{name}“ in „{note}“ nicht gefunden', { name: heading, note: noteTitle(resolved) }))}</p>`
          : renderInternal(section, { ...opts, path: resolved, depth: depth + 1, lineOffset: undefined, embedChain: [...chain, embedKey(resolved, heading)] });
    } else {
      body = renderInternal(src, { ...opts, path: resolved, depth: depth + 1, lineOffset: undefined, embedChain: [...chain, embedKey(resolved, heading)] });
      // No file title when the note starts with it as its heading (it would show twice).
      const first = atxHeading(splitFrontmatter(src).body.trimStart().split('\n')[0] ?? '');
      if (!first || first.level !== 1 || first.text.trim().toLowerCase() !== noteTitle(resolved).toLowerCase())
        title = `<a class="embed-title internal-link" data-href="${escapeAttr(resolved)}" href="${href}">${escapeHtml(noteTitle(resolved))}</a>`;
    }
    return { type: 'html', value: `<div class="embed-note" data-path="${escapeAttr(resolved)}">${title || open}${body}</div>`, data: { embedBlock: true } };
  };

  /** The notes (and sections) around this render: an embed of one of them would repeat itself without end. */
  const chain = opts.embedChain ?? (opts.path ? [opts.path] : []);

  /**
   * ![[Note]] / ![](Note.md) as an embedded note, or null to leave it a link: not a note, nested too deep (3 levels,
   * like the reading view always had), a cycle (the note or section embeds itself, also over other notes), the
   * budget used up, or the text not there (yet). A read-locked note shows a notice, never its text (Q-13).
   */
  const embedNote = (resolved: string, target: string, heading?: string): any => {
    if (!isMarkdown(resolved) || !opts.readNote || depth >= MAX_EMBED_DEPTH) return null;
    if (chain.includes(embedKey(resolved, heading))) return null;
    if (opts.isLocked?.(resolved)) return lockedEmbed(resolved, linkHref(resolved, target, heading));
    const budget = opts.embedBudget ?? { left: MAX_EMBEDS };
    if (budget.left <= 0) return null;
    budget.left--;
    const src = opts.readNote(resolved);
    return src == null ? null : noteEmbed(src, resolved, target, heading);
  };

  /** ![[x.pdf]], ![[ton.mp3]], ![[clip.mp4]] (also as ![](…)): a player or the PDF (a placeholder, see rehypePdfEmbeds). */
  const mediaNode = (resolved: string, media: MediaEmbed, label: string): any => {
    const url = opts.assetUrl!(resolved);
    if (opts.mediaLinks) return el('a', { href: url, className: ['embed-file'], dataPath: resolved }, [{ type: 'text', value: label }]);
    const size = { ...(media.width ? { width: String(media.width) } : {}), ...(media.height ? { height: String(media.height) } : {}) };
    if (media.kind === 'audio') return el('audio', { src: url, controls: true, preload: 'metadata', className: ['embed-audio'], title: label }, []);
    if (media.kind === 'video') return el('video', { src: url, controls: true, preload: 'metadata', className: ['embed-video'], title: label, ...size }, []);
    return el('span', { className: ['pdf-embed'], dataPath: resolved, ...(media.page ? { dataPage: String(media.page) } : {}), ...(media.width ? { dataWidth: String(media.width) } : {}), ...(media.height ? { dataHeight: String(media.height) } : {}) }, [
      // Shown where the PDF cannot be framed (native apps): the file in its own tab, with "Herunterladen".
      el('a', { href: linkHref(resolved, resolved), className: ['internal-link', 'embed-file'], dataHref: resolved }, [{ type: 'text', value: label }]),
    ]);
  };

  findAndReplace(
    tree,
    [
      [
        new RegExp(WIKILINK_RE.source, 'g'),
        (...args: any[]) => {
          const match = [args[0], args[1], args[2], args[3], args[4]] as unknown as RegExpExecArray;
          const link = parseWikiLink(match);
          const resolved = link.target ? resolve(link.target, opts.path) : (opts.path ?? null);
          // A link into another vault reads as the note's title, or the vault's name for [[Vault:]].
          const vaultTarget = !link.alias && link.target && !resolved && opts.isVaultLink?.(link.target) ? link.target.slice(link.target.indexOf(':') + 1).trim() : null;
          const shown = vaultTarget === null ? link.target : vaultTarget ? noteTitle(vaultTarget) : link.target.slice(0, link.target.indexOf(':')).trim();
          const label = link.alias ?? (link.heading && !link.target ? link.heading : shown + (link.heading ? ' > ' + link.heading : ''));

          if (link.embed && resolved) {
            const ext = extname(resolved);
            if (IMAGE_EXTENSIONS.includes(ext) && opts.assetUrl) {
              const props: Record<string, unknown> = { src: opts.assetUrl(resolved), alt: link.alias ?? noteTitle(resolved), className: ['embed-image'] };
              // |300, |300x200 and |Alt|300 (the alias stays the alt text).
              const size = parseImageSize(link.alias);
              if (size) {
                props.width = String(size.width);
                if (size.height) props.height = String(size.height);
                props.alt = size.alt ?? noteTitle(resolved);
              }
              return el('img', props, []);
            }
            if (ext === 'base') return baseEmbed(resolved, link.heading);
            const media = opts.assetUrl ? mediaEmbed(resolved, link.heading, link.alias) : null;
            if (media) return mediaNode(resolved, media, link.alias && !/^\s*\d+(?:x\d+)?\s*$/.test(link.alias) ? link.alias : basename(resolved));
            // A section of the note itself (![[#Teil]]) may be embedded, the whole note not.
            const note = embedNote(resolved, link.target, link.heading);
            if (note) return note;
            if (opts.assetUrl && !isMarkdown(resolved)) {
              return el('a', { href: opts.assetUrl(resolved), className: ['embed-file'], target: '_blank' }, [{ type: 'text', value: label }]);
            }
          }

          return el(
            'a',
            {
              href: linkHref(resolved, link.target, link.heading),
              className: resolved ? ['internal-link'] : opts.isVaultLink?.(link.target) ? ['internal-link', 'vault-link'] : ['internal-link', 'is-unresolved'],
              dataHref: resolved ?? link.target,
              ...(link.heading ? { dataHeading: link.heading } : {}),
            },
            [{ type: 'text', value: label }],
          );
        },
      ],
      [
        new RegExp(HIGHLIGHT_RE.source, 'gu'),
        (_: string, emoji: string | undefined, text: string) => {
          const color = highlightColorOf(emoji);
          return el('mark', color ? { className: [`hl-${color}`] } : {}, [{ type: 'text', value: text }]);
        },
      ],
      [
        new RegExp(TAG_RE.source, 'gu'),
        (_: string, prefix: string, tag: string) => {
          const nodes: PhrasingContent[] = [];
          if (prefix) nodes.push({ type: 'text', value: prefix });
          nodes.push(el('a', { href: opts.tagHref ? opts.tagHref(tag) : `#/tag/${encodeURIComponent(tag)}`, className: ['tag'], dataTag: tag }, [{ type: 'text', value: '#' + tag }]));
          return nodes;
        },
      ],
      // Obsidian comments are hidden in reading view.
      [/%%[^%]*%%/g, () => ''],
    ] as any,
    { ignore: ['link', 'linkReference', 'inlineCode', 'code'] },
  );

  // ![](Notiz.md), ![](Notiz.md#Teil), ![](x.pdf#page=3), ![](ton.mp3): embedded like ![[…]] (vault setting
  // "Markdown links"); images and bases were handled above.
  visit(tree, 'image', (node: any, index, parent: any) => {
    const url: string = node.url ?? '';
    if (!parent || index === undefined || !url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || url.startsWith('//')) return;
    const href = vaultHref(url);
    if (!href?.target) return;
    const resolved = resolve(href.target, opts.path);
    if (!resolved) return;
    // The size (`![Alt|400](x.mp4)`) was taken from the alt text above.
    const hp = node.data?.hProperties ?? {};
    const media = opts.assetUrl ? mediaEmbed(resolved, href.heading, hp.width ? `${hp.width}${hp.height ? 'x' + hp.height : ''}` : null) : null;
    const replacement = media ? mediaNode(resolved, media, (node.alt && !parseImageSize(node.alt) ? node.alt : '') || basename(resolved)) : embedNote(resolved, href.target, href.heading);
    if (replacement) parent.children[index] = replacement;
    // A note not embedded (loading, cycle, too deep): a link to it, never a broken picture of the .md file.
    else if (isMarkdown(resolved))
      parent.children[index] = el('a', { href: linkHref(resolved, href.target, href.heading), className: ['internal-link'], dataHref: resolved, ...(href.heading ? { dataHeading: href.heading } : {}) }, [
        { type: 'text', value: node.alt || noteTitle(resolved) + (href.heading ? ' > ' + href.heading : '') },
      ]);
  });

  // Note embeds are blocks: a paragraph with embeds is split into the text before, the embed, the text after (a
  // <div> inside a <p> would be torn apart by the HTML parser, leaving empty and broken paragraphs).
  visit(tree, 'paragraph', (node: any, index, parent: any) => {
    if (!parent || index === undefined || !node.children.some((c: any) => c.data?.embedBlock)) return;
    const out: any[] = [];
    let run: any[] = [];
    const blank = (c: any) => c.type === 'break' || (c.type === 'text' && !c.value.trim());
    const flush = () => {
      // Line breaks and spaces at the edges of a piece belong to the split.
      while (run.length && blank(run[0])) run.shift();
      while (run.length && blank(run[run.length - 1])) run.pop();
      if (run[0]?.type === 'text') run[0] = { ...run[0], value: run[0].value.replace(/^\s+/, '') };
      const last = run.length - 1;
      // trimEnd, not `/\s+$/` (quadratic on long runs of white space, S-68).
      if (run[last]?.type === 'text') run[last] = { ...run[last], value: run[last].value.trimEnd() };
      if (run.length) out.push({ type: 'paragraph', children: run });
      run = [];
    };
    for (const c of node.children) {
      if (c.data?.embedBlock) {
        flush();
        out.push(c);
      } else run.push(c);
    }
    flush();
    if (node.position && out.length) out[0].position = node.position;
    parent.children.splice(index, 1, ...out);
    return index + out.length;
  });

  // Every top-level block remembers its source line (0-based, like the tasks), so switching between editing and
  // reading keeps the place (2.13.1). Not in embedded notes: their lines belong to another note.
  if (depth === 0)
    for (const node of tree.children as any[]) {
      if (!node.position || node.type === 'html' || node.type === 'yaml') continue;
      node.data = { ...(node.data ?? {}), hProperties: { ...(node.data?.hProperties ?? {}), dataLine: node.position.start.line - 1 + (opts.lineOffset ?? 0) } };
    }
};

const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'mark', 'details', 'summary', 'u', 'kbd', 'abbr', 'figure', 'figcaption', 'span', 'font', 'audio', 'video', ...SVG_TAGS],
  attributes: {
    ...defaultSchema.attributes,
    // Inline drawings (2.30): tags and attributes of inline-svg.ts, their values are checked by cleanInlineSvg.
    ...SVG_ATTRIBUTES,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'className', 'dataHref', 'dataHeading', 'dataTag', 'dataCallout', 'dataPath', 'dataBase', 'dataView', 'dataLine', 'dataTask', 'dataPage', 'dataWidth', 'dataHeight', 'id'],
    // Textmarker / Colorful: inline colors, filtered to safe declarations by rehypeSafeStyle.
    mark: ['style'],
    span: ['style'],
    font: ['color'],
    // The default schema restricts className on <a> to footnote classes; we need our own link classes.
    a: [...(defaultSchema.attributes?.a ?? []).filter((a) => !(Array.isArray(a) && a[0] === 'className')), 'className', 'target'],
    img: [...(defaultSchema.attributes?.img ?? []), 'width', 'height', 'className'],
    details: ['open'],
    // Link card placeholders (2.24): the address the app previews (an http(s) link, checked again there).
    div: [...(defaultSchema.attributes?.div ?? []), 'dataUrl'],
    // Embedded audio and video (![[ton.mp3]]): a player, never autoplay; the CSP allows only own and blob: media.
    audio: ['src', 'controls', 'preload'],
    video: ['src', 'controls', 'preload', 'width', 'height'],
  },
  // The CSS of a <style> is dropped with the tag (2.30; before, its text stayed in the note – or inside a drawing).
  strip: [...(defaultSchema.strip ?? []), 'style'],
  // Images may come from data: URIs (exports) or blob: URLs (authenticated fetches in native apps).
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), 'data', 'blob'] },
};

/** CSS colors only: hex, rgb()/rgba()/hsl()/hsla() with plain numbers, or a color keyword. */
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(\s*[\d.]+%?(?:deg)?\s*(?:[,\s/]\s*[\d.]+%?\s*){2,3}\)|[a-z]{3,20})$/i;
const STYLE_PROPS = new Set(['color', 'background', 'background-color']);

/** Keeps only color declarations from style attributes (no url(), expression(), positioning, …). */
export function safeStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim().replace(/\s*!important$/i, '');
    if (!STYLE_PROPS.has(prop) || !SAFE_COLOR.test(value) || /^(inherit|initial|unset|revert|expression)$/i.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join('; ');
}

/**
 * Raw `<img src="Bilder/x.png">` in a note (2.30): a relative address points into the vault like `![](Bilder/x.png)`
 * – without this the browser asked the app's own origin for it (404). Only pictures of the vault get an address;
 * web addresses, data:, blob: and absolute paths stay as written.
 */
const rehypeRawImages: Plugin<[RenderOptions], any> = (opts) => (tree) => {
  if (!opts.resolve || !opts.assetUrl) return;
  visit(tree, 'element', (node: any) => {
    if (node.tagName !== 'img') return;
    const src = typeof node.properties?.src === 'string' ? node.properties.src.trim() : '';
    if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || /^[/#?]/.test(src)) return;
    const hash = src.search(/[#?]/);
    const resolved = opts.resolve!(decodeHref(hash >= 0 ? src.slice(0, hash) : src), opts.path);
    if (!resolved || !IMAGE_EXTENSIONS.includes(extname(resolved))) return;
    node.properties.src = opts.assetUrl!(resolved);
    const cls = Array.isArray(node.properties.className) ? node.properties.className : [];
    if (!cls.includes('embed-image')) node.properties.className = [...cls, 'embed-image'];
  });
};

/**
 * Embedded PDFs (`span.pdf-embed` from ![[x.pdf]]) get their viewer only after sanitizing – an <iframe> never passes the
 * sanitizer, so nothing written in a note can make one. The frame shows only a PDF of this vault (the path is resolved
 * again, the address comes from `assetUrl`). It has no sandbox attribute: that always blocks plugins, and Chromium's
 * PDF viewer is one (2.19, H1). The answer isolates it instead – the raw route sends CSP `sandbox` (opaque origin, no
 * scripts), the type by the file name and `nosniff`. A blob: or data: address (native apps) has no such answer: no
 * frame then, the link to the file stays (see `framablePdf`).
 */
const rehypePdfEmbeds: Plugin<[RenderOptions], any> = (opts) => (tree) => {
  visit(tree, 'element', (node: any) => {
    const cls = node.properties?.className;
    if (node.tagName !== 'span' || !Array.isArray(cls) || !cls.includes('pdf-embed')) return;
    const path = String(node.properties.dataPath ?? '');
    const resolved = path && opts.resolve ? opts.resolve(path, opts.path) : null;
    const url = resolved && extname(resolved) === 'pdf' && opts.assetUrl ? opts.assetUrl(resolved) : '';
    if (!url || !framablePdf(url)) return;
    const num = (v: unknown) => (/^\d{1,5}$/.test(String(v ?? '')) ? Number(v) : undefined);
    const page = num(node.properties.dataPage);
    const width = num(node.properties.dataWidth);
    const height = num(node.properties.dataHeight);
    node.children = [
      {
        type: 'element',
        tagName: 'iframe',
        properties: { src: mediaSrc(url, { kind: 'pdf', page }), title: basename(resolved!), className: ['embed-pdf'], loading: 'lazy', ...(width ? { width: String(width) } : {}), ...(height ? { height: String(height) } : {}) },
        children: [],
      },
    ];
    return 'skip';
  });
};

/**
 * Footnote links and back links (and the label they point at) take the sanitizer's id prefix, which their targets got –
 * only in the outermost render: embedded notes come through it as HTML and are fixed there once.
 */
const rehypeFootnoteLinks: Plugin<[InternalOptions & { footnotePrefix: string }], any> = (opts) => (tree) => {
  if ((opts.depth ?? 0) > 0) {
    // remark-rehype names the label "footnote-label" without its prefix: an embed's gets the embed's own (no id twice).
    const own = (id: unknown) => (String(id) === 'footnote-label' ? opts.footnotePrefix + 'footnote-label' : String(id));
    visit(tree, 'element', (node: any) => {
      const p = node.properties;
      if (p?.id === 'footnote-label') p.id = own(p.id);
      if (p?.ariaDescribedBy !== undefined) p.ariaDescribedBy = (Array.isArray(p.ariaDescribedBy) ? p.ariaDescribedBy : String(p.ariaDescribedBy).split(/\s+/)).map(own);
    });
    return;
  }
  const prefixed = (id: string) => (id.startsWith(HEADING_ID_PREFIX) ? id : HEADING_ID_PREFIX + id);
  visit(tree, 'element', (node: any) => {
    const p = node.properties;
    if (!p) return;
    if (node.tagName === 'a' && (p.dataFootnoteRef !== undefined || p.dataFootnoteBackref !== undefined) && typeof p.href === 'string' && p.href.startsWith('#'))
      p.href = '#' + prefixed(p.href.slice(1));
    if (p.ariaDescribedBy !== undefined) p.ariaDescribedBy = (Array.isArray(p.ariaDescribedBy) ? p.ariaDescribedBy : String(p.ariaDescribedBy).split(/\s+/)).map((id: string) => prefixed(String(id)));
  });
};

/**
 * Whether a PDF address may go into a frame without a sandbox attribute: only an address the server answers (with its
 * CSP sandbox) – never blob: or data:, whose content would run in the app's origin.
 */
export function framablePdf(url: string): boolean {
  return !/^\s*(blob|data|javascript|filesystem):/i.test(url);
}

/**
 * Classes that may stay on rendered content (W1-03, S-97): the ones this renderer makes itself (callouts, links, tags,
 * embeds, highlights, maths, task lists, footnotes, code languages) and own ones with the prefix `user-` (for CSS
 * snippets). Any other class from a note or an AI answer goes – otherwise `class="modal-backdrop"` would take the
 * app's own styles and lay a fixed layer over the whole app (blocking it, or faking a dialog). Maths and code
 * highlighting add their classes after this step.
 */
const SAFE_CLASS = /^(?:callout|callout-title|callout-content|internal-link|is-unresolved|vault-link|is-locked|tag|base-embed|base-embed-fallback|link-preview|pdf-embed|embed-(?:image|file|note|title|missing|link|pdf|audio|video)|math|math-display|math-inline|math-error|math-pending|task-list-item|contains-task-list|footnotes|data-footnote-backref|sr-only|hl-[a-z]+|language-[\w+#.-]+|user-[\w-]+)$/;

/** Keeps only the allowed classes of a className list. */
export function safeClassNames(list: readonly unknown[]): string[] {
  return list.filter((c): c is string => typeof c === 'string' && SAFE_CLASS.test(c));
}

const rehypeSafeStyle: Plugin<[], any> = () => (tree) => {
  visit(tree, 'element', (node: any) => {
    const p = node.properties;
    if (p?.className !== undefined) {
      const kept = safeClassNames(Array.isArray(p.className) ? p.className : String(p.className).split(/\s+/));
      if (kept.length) p.className = kept;
      else delete p.className;
    }
    if (p?.style !== undefined) {
      const clean = typeof p.style === 'string' ? safeStyle(p.style) : '';
      if (clean) p.style = clean;
      else delete p.style;
    }
    // <font color> (Editing Toolbar plugin) → span with a safe color.
    if (node.tagName === 'font') {
      const c = typeof p?.color === 'string' && SAFE_COLOR.test(p.color.trim()) ? p.color.trim() : null;
      node.tagName = 'span';
      node.properties = c ? { style: `color: ${c}` } : {};
    }
  });
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const escapeAttr = escapeHtml;

/**
 * Renders Obsidian-flavoured markdown to sanitized HTML.
 * The output is safe to inject into the DOM even for content written by other users.
 */
export function renderMarkdown(source: string, opts: RenderOptions = {}): string {
  // Only the public options: the internal ones (depth, budget) belong to the inner renders.
  const { depth: _depth, embedBudget: _budget, lineOffset: _offset, ...pub } = opts as InternalOptions;
  return renderInternal(source, pub);
}

/**
 * rehype-raw without the file: given the file, hast-util-from-parse5 works out the position of the whole note with
 * vfile-location, which looks for a "\r" from every line start to the end of the text – quadratic, seconds for a long
 * note (2.19.1). Nothing after this step reads positions (the source lines are taken in remark already).
 */
const rawTransform = rehypeRaw();
const rehypeRawWithoutPositions: Plugin<[], HastRoot> = () => (tree) => rawTransform(tree, undefined as any);

/**
 * rehype-highlight on each top-level block on its own: it walks with unist-util-visit, which looks up every node's
 * index among its siblings – quadratic among the thousands of blocks under the root (2.19.1). A highlighted code
 * block is always `pre > code`, inside its top-level block, so nothing changes. Its languages are set up once.
 */
const highlightTransform = (rehypeHighlight as any)({ detect: false, ignoreMissing: true });
const highlightBlocks = (tree: any, file: any) => {
  for (const child of tree.children) if (child.type === 'element') highlightTransform({ type: 'root', children: [child] }, file);
};

/** remark-rehype's prefix of footnote ids: none in the note (the sanitizer adds "user-content-"), its own per embed. */
const footnotePrefix = (opts: InternalOptions) => ((opts.depth ?? 0) > 0 ? `embed-${MAX_EMBEDS - (opts.embedBudget?.left ?? MAX_EMBEDS)}-` : '');

function renderInternal(source: string, opts: InternalOptions): string {
  const { body } = splitFrontmatter(source);
  const lineOffset = opts.lineOffset ?? source.slice(0, source.length - body.length).split('\n').length - 1;
  // Formulas ($…$, $$…$$) leave the text before remark parses it, so their TeX stays as written (2.19).
  const math = cutMath(body);
  // Very long paragraphs as several (R2-P01): their parse is quadratic in micromark.
  const split = splitLongParagraphs(math ? math.body : body);
  const file = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkGfmAutolinkPerBlock)
    .use(remarkFrontmatter)
    .use(() => remarkParagraphLines(split))
    .use(() => remarkMathRestore(math))
    .use(() => ((opts.depth ?? 0) === 0 && opts.linkCards ? remarkLinkCards() : undefined))
    .use(remarkVault, { ...opts, lineOffset, embedBudget: opts.embedBudget ?? { left: MAX_EMBEDS } })
    // Footnote ids without remark-rehype's own "user-content-" (the sanitizer adds it once, else they were
    // "user-content-user-content-fn-1" and the links missed them); an embed's footnotes get their own prefix, so they
    // do not clash with the note's.
    .use(remarkRehypeLinear, { allowDangerousHtml: true, clobberPrefix: footnotePrefix(opts) })
    .use(rehypeRawWithoutPositions)
    .use(() => rehypeMathLeftovers(math))
    // Embedded notes are sanitized here and once more in the note around them: the id prefix only once (else the
    // headings of an embed get "user-content-user-content-…" and anchors into it miss).
    .use(rehypeSanitize, ((opts.depth ?? 0) > 0 ? { ...sanitizeSchema, clobberPrefix: '' } : sanitizeSchema) as any)
    .use(rehypeSafeStyle as any)
    .use(() => (tree: any) => cleanInlineSvg(tree, (opts.depth ?? 0) > 0 ? '' : 'user-content-'))
    .use(rehypeRawImages as any, opts)
    .use(rehypePdfEmbeds as any, opts)
    .use(rehypeFootnoteLinks as any, { ...opts, footnotePrefix: footnotePrefix(opts) })
    .use(() => highlightBlocks)
    // KaTeX only in the outermost render, after sanitizing (embedded notes keep their TeX until then); its own
    // output is sanitized with a schema of its own (math.ts).
    .use(() => (tree: any) => ((opts.depth ?? 0) > 0 ? undefined : renderMathInHast(tree, opts.mathJobs)))
    // Raw HTML only from renderMathInHast (sanitized KaTeX output): the sanitizer above drops every other raw node.
    .use(rehypeStringify, { allowDangerousHtml: true })
    .processSync(split ? split.text : math ? math.body : body);
  return String(file);
}
