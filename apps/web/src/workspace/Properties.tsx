import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Calendar, CheckSquare, ChevronDown, ChevronRight, Clock, Code2, Hash, List, Pencil, Plus, Tag, Text, Trash2, X } from 'lucide-react';
import type { Document } from 'yaml';
import { addTag, applyEdit, frontmatterBlock, getProperty, removeProperty, removeTag, renameProperty, setProperty, splitFrontmatter, updateFrontmatter } from '@vault/markdown';
import { PROPERTY_TYPES, applyTextOps, textDiffOps, type PropertyType, t } from '@vault/shared';
import type * as Y from 'yjs';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { openMenu, prompt } from '../components/ui';
import { openExternal } from '../lib/util';
import { routeHref } from '../lib/router';
import { fetchVaultTags, useWorkspace, useWorkspaceStore } from './store';
import { propertyParts, singleLink, type PropertyPart } from './property-links';
import { SuggestTagsButton, TagSuggestBar, TagSuggestChips, useNoteSuggest, usePanelPresence } from './ai-suggest';

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  get text() {
    return t('Text');
  },
  get multitext() {
    return t('Liste');
  },
  get number() {
    return t('Zahl');
  },
  get checkbox() {
    return t('Kontrollkästchen');
  },
  get date() {
    return t('Datum');
  },
  get datetime() {
    return t('Datum und Uhrzeit');
  },
  get tags() {
    return t('Tags');
  },
  get aliases() {
    return t('Aliasse');
  },
};

const TYPE_ICONS: Record<PropertyType, typeof Text> = {
  text: Text,
  multitext: List,
  number: Hash,
  checkbox: CheckSquare,
  date: Calendar,
  datetime: Clock,
  tags: Tag,
  aliases: List,
};

/** Vault property types (.obsidian/types.json), loaded once per vault and shared by all panels. */
const typeCache = new Map<string, Promise<Record<string, PropertyType>>>();
export function usePropertyTypes(vaultId: string): [Record<string, PropertyType>, (key: string, type: PropertyType) => void] {
  const [types, setTypes] = useState<Record<string, PropertyType>>({});
  useEffect(() => {
    let p = typeCache.get(vaultId);
    if (!p) {
      p = api.propertyTypes(vaultId).catch(() => ({}));
      typeCache.set(vaultId, p);
    }
    let alive = true;
    void p.then((t) => alive && setTypes(t));
    return () => {
      alive = false;
    };
  }, [vaultId]);
  const change = (key: string, type: PropertyType) => {
    setTypes((t) => ({ ...t, [key]: type }));
    const p = api.setPropertyTypes(vaultId, { [key]: type });
    typeCache.set(vaultId, p);
    p.catch(toastError);
  };
  return [types, change];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

export function inferType(key: string, value: unknown, types: Record<string, PropertyType>): PropertyType {
  const k = key.toLowerCase();
  if (k === 'tags' || k === 'tag') return 'tags';
  if (k === 'aliases' || k === 'alias') return 'aliases';
  if (types[key]) return types[key];
  if (Array.isArray(value)) return 'multitext';
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string' && DATETIME_RE.test(value)) return 'datetime';
  if (typeof value === 'string' && DATE_RE.test(value)) return 'date';
  return 'text';
}

/** Converts a value when the property type changes (keeps as much as possible). */
function convertValue(value: unknown, type: PropertyType): unknown {
  const list = Array.isArray(value) ? value.map(String) : value == null || value === '' ? [] : [String(value)];
  switch (type) {
    case 'multitext':
    case 'tags':
    case 'aliases':
      return list;
    case 'checkbox':
      return value === true || value === 'true';
    case 'number': {
      const n = Number(list[0]);
      return list.length && !Number.isNaN(n) ? n : null;
    }
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
    case 'datetime':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? (value.length > 10 ? value.slice(0, 16) : value + 'T00:00') : null;
    default:
      return list.join(', ');
  }
}

/** Applies a frontmatter change to a note's live text as a minimal diff (one Yjs transaction). */
export function editFrontmatter(text: Y.Text, mutate: (doc: Document) => void): boolean {
  const before = text.toString();
  let edit;
  try {
    edit = updateFrontmatter(before, mutate);
  } catch (e) {
    toastError(e);
    return false;
  }
  if (!edit) return false;
  const after = applyEdit(before, edit);
  text.doc!.transact(() => applyTextOps(text, textDiffOps(before, after)));
  return true;
}

export function useLiveText(text: Y.Text): string {
  const [value, setValue] = useState(() => text.toString());
  useEffect(() => {
    const update = () => setValue(text.toString());
    update();
    text.observe(update);
    return () => text.unobserve(update);
  }, [text]);
  return value;
}

const FM_SLICE_MAX = 32 * 1024;
const FM_DEBOUNCE_MS = 80;

function sliceFrontmatterHead(text: Y.Text): string {
  const full = text.toString();
  return full.length > FM_SLICE_MAX ? full.slice(0, FM_SLICE_MAX) : full;
}

/**
 * Reads only the frontmatter slice of `text` and skips body edits past the frontmatter span via `Y.TextEvent` delta,
 * avoiding multi-MB `text.toString()` + YAML parses per keystroke (R7-N02). Exported for tests.
 */
export function deltaTouchesFrontmatter(delta: readonly { retain?: number; insert?: unknown; delete?: number }[], limit: number): boolean {
  let pos = 0;
  for (const op of delta) {
    if (op.retain !== undefined) {
      pos += op.retain;
      continue;
    }
    if (pos <= limit) return true;
  }
  return false;
}

export function useFrontmatterText(text: Y.Text): string {
  const [value, setValue] = useState(() => sliceFrontmatterHead(text));
  const limitRef = useRef(512);
  useEffect(() => {
    const sync = () => {
      const head = sliceFrontmatterHead(text);
      const block = frontmatterBlock(head);
      limitRef.current = Math.min(FM_SLICE_MAX, Math.max(512, (block?.to ?? 0) + 128));
      setValue(head);
    };
    sync();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onText = (ev: Y.YTextEvent) => {
      if (!deltaTouchesFrontmatter(ev.changes.delta, limitRef.current)) return;
      // Remote/initial Yjs syncs must update in the same render batch as ReadingView so properties don't push text down later.
      if (!ev.transaction.local) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        sync();
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        sync();
      }, FM_DEBOUNCE_MS);
    };
    text.observe(onText);
    return () => {
      if (timer) clearTimeout(timer);
      text.unobserve(onText);
    };
  }, [text]);
  return value;
}

/** Vault tags for autocompletion (refreshed when content changes; deduplicated via store cache, R7-N09). */
export function useVaultTags(): string[] {
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      fetchVaultTags(vaultId, contentVersion)
        .then((list) => setTags(list.map((x) => x.tag)))
        .catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [vaultId, contentVersion]);
  return tags;
}

export async function promptTag(existing: string[]): Promise<string | null> {
  const tag = await prompt({ title: t('Tag hinzufügen'), label: t('Tag'), placeholder: t('z. B. projekt/idee'), okLabel: t('Hinzufügen'), suggestions: existing });
  return tag ? tag.replace(/^#/, '').trim().replace(/\s+/g, '-') : null;
}

/**
 * Obsidian-like properties panel above a note: typed editors for the frontmatter, tags as chips.
 * Changes are written into the note's YAML (comments and formatting of other keys are kept).
 */
export function PropertiesPanel({ text, readOnly, onShowSource, fileId, path }: { text: Y.Text; readOnly: boolean; onShowSource?: () => void; fileId?: string; path?: string }) {
  const vaultId = useWorkspace((s) => s.vault.id);
  // Suggested tags (2.19, K5): dashed chips in the tags row (or a row of their own), the bar below.
  const suggested = useNoteSuggest((s) => (fileId ? !!s.byFile[fileId]?.tags?.length : false));
  const live = useFrontmatterText(text);
  const [types, setType] = usePropertyTypes(vaultId);
  const vaultTags = useVaultTags();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('vault.properties.collapsed') === '1');
  const { frontmatter, invalid } = useMemo(() => {
    const block = frontmatterBlock(live);
    const fm = splitFrontmatter(live).frontmatter;
    return { frontmatter: fm, invalid: !!block && block.yaml.trim() !== '' && Object.keys(fm).length === 0 };
  }, [live]);
  const keys = Object.keys(frontmatter);
  if (!keys.length && !invalid) return null;

  const edit = (fn: (doc: Document) => void) => {
    if (!readOnly) editFrontmatter(text, fn);
  };

  const addProperty = async () => {
    const name = await prompt({ title: t('Eigenschaft hinzufügen'), label: t('Name'), okLabel: t('Hinzufügen'), suggestions: Object.keys(types) });
    if (!name) return;
    const type = types[name] ?? inferType(name, undefined, types);
    edit((doc) => {
      if (!doc.has(name)) setProperty(doc, name, convertValue(null, type) ?? null);
    });
  };

  return (
    <div className="properties" role="group" aria-label={t('Eigenschaften')}>
      <div className="properties-head">
        <button
          className="properties-toggle"
          onClick={() => {
            setCollapsed(!collapsed);
            localStorage.setItem('vault.properties.collapsed', collapsed ? '0' : '1');
          }}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />} {t('Eigenschaften')}
        </button>
        {onShowSource && (
          <button className="icon-btn small" title={t('Als YAML-Quelltext bearbeiten')} aria-label={t('Quelltext der Eigenschaften')} onClick={onShowSource}>
            <Code2 size={14} />
          </button>
        )}
        {path && !readOnly && (
          <>
            <span className="spacer" />
            <SuggestTagsButton path={path} />
          </>
        )}
      </div>
      {fileId && <PanelPresence fileId={fileId} />}
      {invalid && <div className="error-text properties-invalid">{t('Die Eigenschaften enthalten YAML-Fehler und können nur im Quelltext bearbeitet werden.')}</div>}
      {!collapsed && (
        <>
          {keys.map((key) => {
            const value = frontmatter[key];
            const type = inferType(key, value, types);
            const Icon = TYPE_ICONS[type];
            return (
              <div className="property-row" key={key}>
                <button
                  className="property-key"
                  disabled={readOnly}
                  title={t('{value} – klicken für Optionen', { value: PROPERTY_TYPE_LABELS[type] })}
                  onClick={(e) =>
                    openMenu(e, [
                      {
                        label: t('Typ'),
                        items: PROPERTY_TYPES.filter((t) => t !== 'tags' && t !== 'aliases').map((t) => ({
                          label: (t === type ? '✓ ' : '') + PROPERTY_TYPE_LABELS[t],
                          onClick: () => {
                            setType(key, t);
                            edit((doc) => setProperty(doc, key, convertValue(getProperty(doc, key), t)));
                          },
                        })),
                      },
                      {
                        label: t('Umbenennen'),
                        onClick: async () => {
                          const next = await prompt({ title: t('Eigenschaft umbenennen'), label: t('Name'), value: key, okLabel: t('Umbenennen') });
                          if (next && next !== key) edit((doc) => renameProperty(doc, key, next));
                        },
                      },
                      'separator',
                      { label: t('Entfernen'), icon: <Trash2 size={15} />, danger: true, onClick: () => edit((doc) => removeProperty(doc, key)) },
                    ])
                  }
                >
                  <Icon size={14} />
                  <span>{key}</span>
                </button>
                <div className="property-value">
                  <PropertyEditor
                    name={key}
                    type={type}
                    value={value}
                    readOnly={readOnly}
                    suggestions={type === 'tags' ? vaultTags : []}
                    onChange={(v) => edit((doc) => setProperty(doc, key, v))}
                    onAddTag={(t) => edit((doc) => addTag(doc, t))}
                    onRemoveTag={(t) => edit((doc) => removeTag(doc, t))}
                    extra={type === 'tags' && fileId ? <TagSuggestChips fileId={fileId} text={text} readOnly={readOnly} /> : undefined}
                  />
                </div>
              </div>
            );
          })}
          {fileId && suggested && !keys.some((k) => inferType(k, frontmatter[k], types) === 'tags') && (
            <div className="property-row">
              <span className="property-key">
                <Tag size={14} />
                <span>tags</span>
              </span>
              <div className="property-value">
                <TagSuggestChips fileId={fileId} text={text} readOnly={readOnly} />
              </div>
            </div>
          )}
          {!readOnly && (
            <button className="property-add" onClick={addProperty}>
              <Plus size={14} /> {t('Eigenschaft hinzufügen')}
            </button>
          )}
        </>
      )}
      {fileId && <TagSuggestBar fileId={fileId} text={text} readOnly={readOnly} />}
    </div>
  );
}

/** While this panel is mounted it shows a note's suggested tags (not the card above the note). */
function PanelPresence({ fileId }: { fileId: string }) {
  usePanelPresence(fileId);
  return null;
}

function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v) => v != null).map(String);
  if (typeof value === 'string' && value.trim()) return value.split(/[,]\s*/).filter(Boolean);
  return [];
}

function PropertyEditor({
  name,
  type,
  value,
  readOnly,
  suggestions,
  onChange,
  onAddTag,
  onRemoveTag,
  extra,
}: {
  name: string;
  type: PropertyType;
  value: unknown;
  readOnly: boolean;
  suggestions: string[];
  onChange: (v: unknown) => void;
  onAddTag: (t: string) => void;
  onRemoveTag: (t: string) => void;
  /** Shown after the chips (suggested tags, 2.19 K5). */
  extra?: ReactNode;
}) {
  if (type === 'checkbox') return <input type="checkbox" className="property-checkbox" checked={value === true} disabled={readOnly} onChange={(e) => onChange(e.target.checked)} aria-label={name} />;
  if (type === 'tags' || type === 'aliases' || type === 'multitext') {
    const items = listOf(value);
    const isTags = type === 'tags';
    return (
      <ChipList
        name={name}
        items={isTags ? items.map((t) => t.replace(/^#/, '')) : items}
        tags={isTags}
        readOnly={readOnly}
        suggestions={suggestions}
        onAdd={(v) => (isTags ? onAddTag(v) : onChange([...items, v]))}
        onRemove={(v, i) => (isTags ? onRemoveTag(v) : onChange(items.filter((_, j) => j !== i)))}
        extra={extra}
      />
    );
  }
  return <ScalarInput name={name} type={type} value={value} readOnly={readOnly} onChange={onChange} />;
}

/** Follows a link of a property value: in the vault (Mod+click: new tab) or a web address. */
function followPropertyLink(store: ReturnType<typeof useWorkspaceStore>, p: Exclude<PropertyPart, { kind: 'text' }>, e: React.MouseEvent | React.KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  if (p.kind === 'url') return openExternal(p.url);
  void store.getState().followLink(p.target, { newTab: e.metaKey || e.ctrlKey, heading: p.heading });
}

/**
 * A text value with links, like Obsidian (2.19, Q-37): the links open the note (Mod+click: new tab), a click beside
 * them (or Enter on the field) edits the value as text.
 */
export function PropertyLinks({ name, parts, readOnly, onEdit }: { name: string; parts: PropertyPart[]; readOnly: boolean; onEdit: () => void }) {
  const store = useWorkspaceStore();
  const resolver = useWorkspace((s) => s.resolver);
  const vaultId = useWorkspace((s) => s.vault.id);
  const from = store.getState().activePath() ?? undefined;
  return (
    // A click beside the links edits (mouse); the edit button is the way for the keyboard and screen readers.
    <div role="group" aria-label={name} className={`property-input property-links${readOnly ? ' is-readonly' : ''}`} onClick={() => !readOnly && onEdit()}>
      {parts.map((p, i) => {
        if (p.kind === 'text') return <span key={i}>{p.text}</span>;
        const path = p.kind === 'link' ? resolver(p.target, from) : null;
        return (
          <a
            key={i}
            // A real address: middle click and "open in new window" work like for any link of the app.
            href={p.kind === 'url' ? p.url : path ? routeHref({ name: 'vault', vaultId, path }) : '#'}
            className={p.kind === 'url' ? 'external-link' : `internal-link${path ? '' : ' is-unresolved'}`}
            onClick={(e) => followPropertyLink(store, p, e)}
          >
            {p.text}
          </a>
        );
      })}
      {!readOnly && (
        <button
          type="button"
          className="icon-btn small property-links-edit"
          aria-label={t('{name} bearbeiten', { name })}
          title={t('Bearbeiten')}
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
        >
          <Pencil size={13} />
        </button>
      )}
    </div>
  );
}

function ScalarInput({ name, type, value, readOnly, onChange }: { name: string; type: PropertyType; value: unknown; readOnly: boolean; onChange: (v: unknown) => void }) {
  const initial = value == null ? '' : String(value);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  useEffect(() => setDraft(initial), [initial]);
  // Links in a text value are shown as links until the value is edited (2.19).
  const parts = type === 'text' && !editing ? propertyParts(initial) : null;
  if (parts) return <PropertyLinks name={name} parts={parts} readOnly={readOnly} onEdit={() => setEditing(true)} />;
  const commit = () => {
    if (draft === initial) return;
    if (type === 'number') {
      const n = Number(draft.replace(',', '.'));
      onChange(draft.trim() === '' ? null : Number.isNaN(n) ? draft : n);
    } else onChange(draft === '' ? null : draft);
  };
  const inputType = type === 'number' ? 'text' : type === 'date' ? 'date' : type === 'datetime' ? 'datetime-local' : 'text';
  return (
    <input
      className="property-input"
      type={inputType}
      inputMode={type === 'number' ? 'decimal' : undefined}
      value={type === 'datetime' ? draft.slice(0, 16) : draft}
      placeholder={t('Leer')}
      disabled={readOnly}
      aria-label={name}
      autoFocus={editing}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        commit();
        setEditing(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setDraft(initial);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function ChipList({
  name,
  items,
  tags,
  readOnly,
  suggestions,
  onAdd,
  onRemove,
  onChipClick,
  extra,
}: {
  name: string;
  items: string[];
  tags?: boolean;
  readOnly: boolean;
  suggestions?: string[];
  onAdd: (v: string) => void;
  onRemove: (v: string, index: number) => void;
  onChipClick?: (v: string) => void;
  extra?: ReactNode;
}) {
  const [draft, setDraft] = useState('');
  const store = useWorkspaceStore();
  const listId = `chips-${name.replace(/\W/g, '')}`;
  const add = () => {
    const v = (tags ? draft.replace(/^#/, '').replace(/\s+/g, '-') : draft).trim();
    if (v) onAdd(v);
    setDraft('');
  };
  return (
    <div className="chip-list">
      {items.map((item, i) => {
        // A list item that is a link ("[[Note]]") opens it, like Obsidian (2.19, Q-37).
        const link = !tags && !onChipClick ? singleLink(item) : null;
        return (
          <span key={item + i} className={`chip ${tags ? 'chip-tag' : ''}${link ? ' chip-link' : ''}`}>
            <button
              className={`chip-label${link ? ' is-link' : ''}`}
              title={link && link.text !== item ? item : undefined}
              onClick={(e) => (link ? followPropertyLink(store, link, e) : onChipClick ? onChipClick(item) : tags ? store.getState().setModal('search', `tag:${item}`) : undefined)}
              tabIndex={tags || onChipClick || link ? 0 : -1}
            >
              {tags ? '#' : ''}
              {link ? link.text : item}
            </button>
            {!readOnly && (
              <button type="button" className="chip-x" aria-label={t('{name} entfernen', { name: item })} title={t('Entfernen')} onClick={() => onRemove(item, i)}>
                <X size={12} />
              </button>
            )}
          </span>
        );
      })}
      {extra}
      {!readOnly && (
        <>
          <input
            className="chip-input"
            value={draft}
            placeholder={items.length ? '' : tags ? t('Tag hinzufügen …') : t('Hinzufügen …')}
            aria-label={tags ? t('Tag zu {name} hinzufügen', { name }) : t('Wert zu {name} hinzufügen', { name })}
            list={suggestions?.length ? listId : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || (e.key === ',' && draft.trim())) {
                e.preventDefault();
                add();
              }
              if (e.key === 'Backspace' && !draft && items.length) onRemove(items[items.length - 1], items.length - 1);
            }}
            onBlur={() => draft.trim() && add()}
          />
          {suggestions?.length ? (
            <datalist id={listId}>
              {suggestions.filter((s) => !items.includes(s)).slice(0, 300).map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          ) : null}
        </>
      )}
    </div>
  );
}


