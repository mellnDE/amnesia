import {
  AlertTriangle, Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Book, BookOpen, Bookmark, Calendar, Check, CheckCircle2, Circle, Clock, Cloud, Coffee, Eye, File,
  FileText, Flag, Folder, Frown, Gift, Globe, Heart, HelpCircle, Home, Image, Inbox, Info, Lightbulb, Link, Lock, Mail, MapPin, Minus, Moon, Music, Pencil, Phone, Pin,
  Plus, Rocket, ShoppingCart, Smile, Star, Sun, Tag, ThumbsDown, ThumbsUp, Trophy, User, Users, X, XCircle, Zap,
} from 'lucide-react';
import { renderMarkdown } from '@vault/markdown';
import {
  BooleanValue,
  DateValue,
  DurationValue,
  ErrorValue,
  FileValue,
  HtmlValue,
  IconValue,
  ImageValue,
  LinkValue,
  ListValue,
  NullValue,
  NumberValue,
  ObjectValue,
  RelativeDateValue,
  TagValue,
  UrlValue,
  Value,
  displayDate,
  shortName,
  stripSubpath,
  toText,
} from '@vault/bases';
import { t } from '@vault/shared';
import { openMenu, type MenuEntry } from '../../components/ui';
import { useWorkspace, useWorkspaceStore } from '../store';
import { copyLinkMenu } from '../copy-link';

/** How Obsidian shows a date: "L" / "L LT" in the app language. */
export function formatDate(d: DateValue): string {
  return displayDate(d.date, d.time);
}

/** Numbers show like in Obsidian: plain (no thousands separators), infinity as ∞. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n) && !Number.isNaN(n)) return n < 0 ? '-∞' : '∞';
  return String(n);
}

/** URL for an image value or path: vault attachments through the authenticated asset cache. */
export function useImageUrl(): (v: Value | string | null) => string | null {
  const assets = useWorkspace((s) => s.assets);
  const resolver = useWorkspace((s) => s.resolver);
  useWorkspace((s) => s.contentVersion);
  return (v) => {
    let src: string | null = null;
    if (typeof v === 'string') src = v;
    else if (v instanceof ImageValue) src = v.data;
    else if (v instanceof LinkValue) src = v.resolve()?.path ?? stripSubpath(v.data);
    else if (v instanceof FileValue) src = v.file.path;
    else if (v instanceof UrlValue) src = v.data;
    else if (v instanceof ListValue) return v.length() ? imageUrlOf(v.get(0), assets, resolver) : null;
    else if (v && !(v instanceof NullValue)) src = v.toString().replace(/^!?\[\[|\]\]$/g, '');
    if (!src) return null;
    if (/^https?:\/\//i.test(src)) return src;
    const path = resolver(src) ?? src;
    return assets.get(path) ?? null;
  };
}

function imageUrlOf(v: Value, assets: { get(p: string): string | null | undefined }, resolver: (t: string) => string | null): string | null {
  const src = v instanceof LinkValue ? (v.resolve()?.path ?? v.data) : v instanceof FileValue ? v.file.path : v instanceof NullValue ? null : v.toString().replace(/^!?\[\[|\]\]$/g, '');
  if (!src) return null;
  if (/^https?:\/\//i.test(src)) return src;
  return assets.get(resolver(src) ?? src) ?? null;
}

/** icon("name") values: common lucide icons (the full set would add ~700 KB to the app). */
export const ICONS: Record<string, typeof Star> = {
  star: Star, heart: Heart, check: Check, 'check-circle': CheckCircle2, 'circle-check': CheckCircle2, x: X, 'x-circle': XCircle, 'circle-x': XCircle,
  circle: Circle, flag: Flag, book: Book, 'book-open': BookOpen, bookmark: Bookmark, calendar: Calendar, clock: Clock, file: File, 'file-text': FileText,
  folder: Folder, home: Home, house: Home, image: Image, link: Link, lock: Lock, 'map-pin': MapPin, music: Music, pencil: Pencil, pin: Pin, tag: Tag,
  user: User, users: Users, zap: Zap, 'alert-triangle': AlertTriangle, 'triangle-alert': AlertTriangle, info: Info, 'help-circle': HelpCircle,
  smile: Smile, frown: Frown, sun: Sun, moon: Moon, cloud: Cloud, coffee: Coffee, gift: Gift, trophy: Trophy, rocket: Rocket, lightbulb: Lightbulb,
  'thumbs-up': ThumbsUp, 'thumbs-down': ThumbsDown, eye: Eye, archive: Archive, inbox: Inbox, mail: Mail, phone: Phone, globe: Globe, 'shopping-cart': ShoppingCart,
  'arrow-up': ArrowUp, 'arrow-down': ArrowDown, 'arrow-right': ArrowRight, 'arrow-left': ArrowLeft, plus: Plus, minus: Minus,
};
export const iconFor = (name: string) => ICONS[name.replace(/^lucide-/, '').toLowerCase()] ?? null;

function LucideIcon({ name }: { name: string }) {
  const Icon = iconFor(name);
  return Icon ? <Icon size={16} aria-label={name} /> : <HelpCircle size={16} aria-label={name} className="faint" />;
}

/** Renders any base value like Obsidian's renderTo (links clickable, lists as chips, dates localized). */
export function ValueView({ value, error }: { value: Value | null | undefined; error?: string | null }) {
  const store = useWorkspaceStore();
  const imageUrl = useImageUrl();
  if (error)
    return (
      <span className="base-error" title={error}>
        <AlertTriangle size={12} /> {error}
      </span>
    );
  const v = value;
  if (!v || v instanceof NullValue) return null;
  if (v instanceof ErrorValue)
    return (
      <span className="base-error" title={v.message}>
        <AlertTriangle size={12} /> {v.message}
      </span>
    );
  const open = (target: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void store.getState().followLink(target, { newTab: e.metaKey || e.ctrlKey });
  };
  if (v instanceof BooleanValue) return <input type="checkbox" checked={v.data} readOnly disabled tabIndex={-1} className="base-checkbox" aria-label={v.data ? t('ja') : t('nein')} />;
  if (v instanceof NumberValue) return <span className="base-number">{formatNumber(v.data)}</span>;
  if (v instanceof RelativeDateValue) return <span className={v.time ? 'mod-datetime' : 'mod-date'}>{v.relative()}</span>;
  if (v instanceof DateValue) return <span>{formatDate(v)}</span>;
  if (v instanceof DurationValue) return <span>{v.toString()}</span>;
  if (v instanceof FileValue || v instanceof LinkValue) {
    const path = v instanceof FileValue ? v.file.path : (v.resolve()?.path ?? null);
    const target = v instanceof FileValue ? v.file.path : v.data;
    const label = v instanceof LinkValue && v.display ? v.display.toString() : path ? shortName(path) : v instanceof LinkValue ? v.data : '';
    return (
      <a href="#" className={`internal-link ${path ? '' : 'is-unresolved'}`} data-href={target} onClick={(e) => open(path ?? target, e)}>
        {label}
      </a>
    );
  }
  if (v instanceof UrlValue) {
    const safe = /^(https?|mailto|obsidian):/i.test(v.data);
    return safe ? (
      <a href={v.data} className="external-link" target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
        {v.display ? v.display.toString() : v.data}
      </a>
    ) : (
      <span>{v.display ? v.display.toString() : v.data}</span>
    );
  }
  if (v instanceof TagValue) return <span className="tag">{v.data.slice(1)}</span>;
  if (v instanceof ImageValue) {
    const url = imageUrl(v);
    return url ? <img className="base-image" src={url} alt="" /> : <span className="faint">{v.data}</span>;
  }
  if (v instanceof IconValue) return <LucideIcon name={v.data} />;
  if (v instanceof HtmlValue) return <span className="base-html markdown-rendered" dangerouslySetInnerHTML={{ __html: renderMarkdown(v.data) }} />;
  if (v instanceof ListValue)
    return (
      <span className="base-list-value value-list-container">
        {v.items().map((x, i) => (
          <span key={i} className="base-chip value-list-element">
            <ValueView value={x} />
          </span>
        ))}
      </span>
    );
  if (v instanceof ObjectValue) return <code className="base-object">{v.toString()}</code>;
  return <span>{v.toString()}</span>;
}

/** Link to the row's file (file.name). */
type MenuPos = { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void };

/**
 * Obsidian's file menu (right click on a card, kanban card or file link in a base), without what this app
 * has no counterpart for (split panes, windows, bookmarks, system file manager).
 */
export function fileMenu(e: MenuPos, store: ReturnType<typeof useWorkspaceStore>, path: string) {
  const ws = store.getState();
  openMenu(e, [...fileLinkMenuItems(store, path), ws.perms.write && 'separator', ws.perms.write && { label: t('Datei löschen'), danger: true, onClick: () => void ws.remove(path) }]);
}

/** The link part of the file menu (Obsidian's handleLinkContextMenu), for menus that add their own items. */
export function fileLinkMenuItems(store: ReturnType<typeof useWorkspaceStore>, path: string): MenuEntry[] {
  const ws = store.getState();
  const write = ws.perms.write;
  return [
    { label: t('In neuem Tab öffnen'), onClick: () => ws.openFile(path, { newTab: true }) },
    write && 'separator',
    write && { label: t('Umbenennen'), onClick: () => void ws.rename(path) },
    write && { label: t('Verschieben nach …'), onClick: () => ws.setModal('move', path) },
    'separator',
    // The same submenu as in the file tree, on tabs and in the note header (Q-81).
    copyLinkMenu(store, path),
  ];
}

export function FileLink({ path }: { path: string }) {
  const store = useWorkspaceStore();
  return (
    <a
      href="#"
      className="internal-link base-file-link"
      onContextMenu={(e) => fileMenu(e, store, path)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        store.getState().openFile(path, { newTab: e.metaKey || e.ctrlKey });
      }}
    >
      {shortName(path)}
    </a>
  );
}

export { toText };
