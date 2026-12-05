import { t } from '@vault/shared';
import { IS_NATIVE } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';

/**
 * A view card as a picture (2.20, "Als PNG speichern", "Als SVG speichern", "Bild kopieren"), without a library: the
 * card is cloned with its computed styles inlined, put into an SVG `foreignObject` and drawn onto a canvas. Charts are
 * SVG already: "Als SVG speichern" writes them (with title and legend) as a plain SVG file. Maps (tiles from another
 * origin, canvas) are left out with a note. Mini apps run in an opaque sandbox frame and cannot be drawn at all, the
 * card does not offer these entries for them.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
/** Space around the card in the picture. */
const PAD = 16;
/** Chrome of the card that does not belong in the picture. */
const SKIP = '.iu-head .icon-btn, .iu-edit, .iu-tip, .iu-foot';
/** Inherited properties always written (a child equal to the browser default must not take its parent's value). */
const ALWAYS = new Set(['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'text-align', 'white-space', 'letter-spacing', 'visibility', 'fill', 'stroke', 'text-anchor']);
/** What an SVG chart needs written onto its elements to look the same outside the app. */
const SVG_PROPS = [
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'font-size',
  'font-family',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'display',
  'visibility',
];

/** Whether the card has a chart that can be saved as SVG. */
export function hasChart(card: HTMLElement | null): boolean {
  return !!card?.querySelector('.iu-chart-wrap svg.iu-chart, .iu-chart-wrap .iu-pie svg');
}

function fileName(title: string, ext: string): string {
  const base =
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || t('Ansicht');
  return `${base}.${ext}`;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Browser defaults per tag, read in an empty frame (no stylesheet): only what differs from them is written. */
class Defaults {
  private frame: HTMLIFrameElement;
  private cache = new Map<string, Map<string, string>>();
  constructor() {
    this.frame = document.createElement('iframe');
    this.frame.setAttribute('aria-hidden', 'true');
    this.frame.tabIndex = -1;
    this.frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:10px;height:10px;border:0;visibility:hidden';
    document.body.appendChild(this.frame);
  }
  of(el: Element): Map<string, string> {
    const key = `${el.namespaceURI}|${el.localName}`;
    let map = this.cache.get(key);
    if (map) return map;
    map = new Map();
    const doc = this.frame.contentDocument;
    if (doc?.body) {
      const probe = el.namespaceURI === SVG_NS ? doc.createElementNS(SVG_NS, el.localName) : doc.createElement(el.localName);
      const host = el.namespaceURI === SVG_NS && el.localName !== 'svg' ? doc.body.appendChild(doc.createElementNS(SVG_NS, 'svg')) : doc.body;
      host.appendChild(probe);
      const cs = this.frame.contentWindow!.getComputedStyle(probe);
      for (let i = 0; i < cs.length; i++) map.set(cs[i], cs.getPropertyValue(cs[i]));
      probe.remove();
      if (host !== doc.body) host.remove();
    }
    this.cache.set(key, map);
    return map;
  }
  dispose() {
    this.frame.remove();
  }
}

/** Writes the computed style of `src` onto `dst` (only what differs from the browser default). */
function inline(src: Element, dst: Element, defaults: Defaults) {
  const cs = getComputedStyle(src);
  const base = defaults.of(src);
  let text = '';
  for (let i = 0; i < cs.length; i++) {
    const p = cs[i];
    if (p.startsWith('--') || p.startsWith('transition') || p.startsWith('animation')) continue;
    const v = cs.getPropertyValue(p);
    if (!ALWAYS.has(p) && base.get(p) === v) continue;
    text += `${p}:${v};`;
  }
  dst.setAttribute('style', text);
}

/** A picture of an element of the page as data URL (canvas and same-origin images); null when it cannot be read. */
async function dataUrlOf(el: HTMLImageElement | HTMLCanvasElement): Promise<string | null> {
  try {
    if (el instanceof HTMLCanvasElement) return el.toDataURL('image/png');
    if (!el.complete || !el.naturalWidth) await el.decode();
    const c = document.createElement('canvas');
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    c.getContext('2d')!.drawImage(el, 0, 0);
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** The card cloned with inlined styles, ready for a foreignObject; `map` tells whether a map was left out. */
async function cloneCard(card: HTMLElement): Promise<{ node: Element; width: number; height: number; map: boolean }> {
  const defaults = new Defaults();
  let map = false;
  try {
    const rect = card.getBoundingClientRect();
    const width = Math.ceil(rect.width);
    const height = Math.ceil(Math.max(rect.height, card.scrollHeight));
    const pics: Promise<void>[] = [];
    const walk = (src: Element, dst: Element) => {
      inline(src, dst, defaults);
      if (src instanceof HTMLInputElement) {
        if (src.type !== 'checkbox' && src.type !== 'radio') dst.setAttribute('value', src.value);
        else if (src.checked) dst.setAttribute('checked', '');
        else dst.removeAttribute('checked');
      } else if (src instanceof HTMLTextAreaElement) dst.textContent = src.value;
      else if (src instanceof HTMLSelectElement)
        Array.from(dst.querySelectorAll('option')).forEach((o, i) => (i === src.selectedIndex ? o.setAttribute('selected', '') : o.removeAttribute('selected')));
      else if (src instanceof HTMLImageElement || src instanceof HTMLCanvasElement) {
        const img = src;
        pics.push(
          dataUrlOf(img).then((url) => {
            if (dst instanceof HTMLCanvasElement) {
              const pic = document.createElementNS(XHTML_NS, 'img');
              pic.setAttribute('style', dst.getAttribute('style') ?? '');
              if (url) pic.setAttribute('src', url);
              dst.replaceWith(pic);
            } else if (url) dst.setAttribute('src', url);
            else dst.removeAttribute('src');
            dst.removeAttribute('srcset');
          }),
        );
      }
      const a = Array.from(src.children);
      const b = Array.from(dst.children);
      a.forEach((child, i) => {
        const copy = b[i];
        if (!copy) return;
        if (child.matches(SKIP) || child.tagName === 'IFRAME' || child.tagName === 'SCRIPT') return copy.remove();
        if (child.classList.contains('iu-map')) {
          // Map tiles come from another origin (and MapLibre draws into a canvas): a box with a note instead.
          map = true;
          const box = document.createElementNS(XHTML_NS, 'div');
          const r = child.getBoundingClientRect();
          box.setAttribute(
            'style',
            `box-sizing:border-box;width:${Math.round(r.width)}px;height:${Math.round(r.height)}px;display:flex;align-items:center;justify-content:center;border:1px dashed currentColor;border-radius:8px;opacity:.6;font:13px ${getComputedStyle(card).fontFamily}`,
          );
          box.textContent = t('Karte (im Bild nicht enthalten)');
          return copy.replaceWith(box);
        }
        walk(child, copy);
      });
    };
    const node = card.cloneNode(true) as Element;
    walk(card, node);
    await Promise.all(pics);
    // The card as it shows, also when it is in fullscreen (fixed) or scrolls.
    const st = (node as HTMLElement).style;
    st.setProperty('margin', '0');
    st.setProperty('position', 'static');
    st.setProperty('transform', 'none');
    st.setProperty('width', `${width}px`);
    st.setProperty('height', `${height}px`);
    st.setProperty('max-width', 'none');
    st.setProperty('max-height', 'none');
    st.setProperty('overflow', 'hidden');
    st.setProperty('box-sizing', 'border-box');
    node.setAttribute('xmlns', XHTML_NS);
    return { node, width, height, map };
  } finally {
    defaults.dispose();
  }
}

/** The page's background behind the card. */
function pageBackground(card: HTMLElement): string {
  for (let el: HTMLElement | null = card.parentElement; el; el = el.parentElement) {
    const bg = getComputedStyle(el).backgroundColor;
    if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
  }
  return getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#fff';
}

/** The card as PNG (twice the size for sharp text; at least the device's pixel ratio). */
export async function cardPng(card: HTMLElement): Promise<Blob> {
  const { node, width, height, map } = await cloneCard(card);
  if (map) toast(t('Karten lassen sich nicht als Bild speichern – im Bild steht ein Platzhalter'), 'info');
  const w = width + PAD * 2;
  const h = height + PAD * 2;
  const html = new XMLSerializer().serializeToString(node);
  const svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><foreignObject x="${PAD}" y="${PAD}" width="${width}" height="${height}">${html}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const scale = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.fillStyle = pageBackground(card);
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error(t('Bild konnte nicht erstellt werden')))), 'image/png'));
}

/** "Als PNG speichern"; in the apps (WebView without downloads) into the clipboard. */
export async function saveCardPng(card: HTMLElement, title: string): Promise<void> {
  if (IS_NATIVE) return copyCardImage(card);
  try {
    download(await cardPng(card), fileName(title, 'png'));
  } catch (e) {
    toastError(e);
  }
}

/** "Bild kopieren": the PNG into the clipboard; without image clipboard (older browsers) as a download. */
export function copyCardImage(card: HTMLElement): void {
  const fallback = (why: string) => {
    toast(why, 'info');
    if (!IS_NATIVE)
      void cardPng(card)
        .then((b) => download(b, fileName(card.getAttribute('aria-label') ?? '', 'png')))
        .catch(toastError);
  };
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return fallback(t('Der Browser kann hier keine Bilder kopieren – das Bild wird gespeichert.'));
  try {
    // The item is made within the click (Safari), its content follows.
    const item = new ClipboardItem({ 'image/png': cardPng(card) });
    navigator.clipboard.write([item]).then(
      () => toast(t('Bild kopiert'), 'success'),
      () => fallback(t('Der Browser kann hier keine Bilder kopieren – das Bild wird gespeichert.')),
    );
  } catch {
    fallback(t('Der Browser kann hier keine Bilder kopieren – das Bild wird gespeichert.'));
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One chart as SVG elements with inlined presentation styles (no classes or variables of the app). */
function chartPart(svg: SVGSVGElement): { inner: string; viewBox: string; width: number; height: number } {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const a = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const b = [copy, ...Array.from(copy.querySelectorAll('*'))];
  a.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const dst = b[i];
    if (el.classList.contains('iu-cursor')) return void dst.setAttribute('data-drop', '');
    dst.removeAttribute('class');
    for (const p of SVG_PROPS) {
      const v = cs.getPropertyValue(p);
      if (v) dst.setAttribute(p, v);
    }
  });
  copy.querySelectorAll('[data-drop]').forEach((el) => el.remove());
  const r = svg.getBoundingClientRect();
  const xml = new XMLSerializer();
  return {
    inner: Array.from(copy.childNodes)
      .map((n) => xml.serializeToString(n))
      .join(''),
    viewBox: svg.getAttribute('viewBox') ?? `0 0 ${r.width} ${r.height}`,
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

/** The charts of a card as one SVG file: title, then each chart with its title and legend. */
export function cardChartsSvg(card: HTMLElement, title: string): string | null {
  const wraps = Array.from(card.querySelectorAll<HTMLElement>('.iu-chart-wrap')).filter((w) => w.querySelector('svg.iu-chart, .iu-pie svg'));
  if (!wraps.length) return null;
  const cs = getComputedStyle(card);
  const font = cs.fontFamily.replace(/"/g, "'");
  const color = cs.color;
  const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim() || color;
  const width = Math.round(Math.max(...wraps.map((w) => w.getBoundingClientRect().width)));
  const parts: string[] = [];
  let y = PAD;
  parts.push(`<text x="${PAD}" y="${y + 16}" font-size="16" font-weight="600" fill="${color}">${esc(title)}</text>`);
  y += 30;
  for (const wrap of wraps) {
    const sub = wrap.querySelector('.iu-subcard-title')?.textContent?.trim();
    if (sub) {
      parts.push(`<text x="${PAD}" y="${y + 13}" font-size="13" font-weight="600" fill="${color}">${esc(sub)}</text>`);
      y += 22;
    }
    const svg = wrap.querySelector<SVGSVGElement>('svg.iu-chart, .iu-pie svg')!;
    const c = chartPart(svg);
    parts.push(`<svg x="${PAD}" y="${y}" width="${c.width}" height="${c.height}" viewBox="${esc(c.viewBox)}">${c.inner}</svg>`);
    y += c.height + 8;
    // Legend: a coloured square and the text of each entry, wrapped to the width.
    let x = PAD;
    const items = Array.from(wrap.querySelectorAll<HTMLElement>('.iu-legend > span, .iu-pie-legend li'));
    if (items.length) y += 4;
    for (const it of items) {
      const sw = it.querySelector('i');
      const fill = sw ? getComputedStyle(sw).backgroundColor : color;
      const text = (it.textContent ?? '').replace(/\s+/g, ' ').trim();
      const w = 18 + text.length * 7 + 14;
      if (x > PAD && x + w > PAD + width) {
        x = PAD;
        y += 20;
      }
      parts.push(`<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="${fill}"/><text x="${x + 16}" y="${y + 9.5}" font-size="12" fill="${muted}">${esc(text)}</text>`);
      x += w;
    }
    if (items.length) y += 20;
    y += 12;
  }
  const w = width + PAD * 2;
  const h = Math.round(y + PAD - 12);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${esc(font)}"><rect width="100%" height="100%" fill="${cs.backgroundColor}"/>${parts.join('')}</svg>\n`;
}

/** "Als SVG speichern": the card's charts; in the apps into the clipboard as text. */
export async function saveCardSvg(card: HTMLElement, title: string): Promise<void> {
  try {
    const svg = cardChartsSvg(card, title);
    if (!svg) {
      toast(t('Diese Ansicht enthält kein Diagramm'), 'info');
      return;
    }
    if (IS_NATIVE) {
      await navigator.clipboard.writeText(svg);
      toast(t('SVG in die Zwischenablage kopiert'), 'success');
      return;
    }
    download(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), fileName(title, 'svg'));
  } catch (e) {
    toastError(e);
  }
}
