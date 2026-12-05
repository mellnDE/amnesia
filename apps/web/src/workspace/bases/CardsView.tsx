import { FileValue, LinkValue, ListValue, NullValue, StringValue, Value, toPropertyId, type RowContext } from '@vault/bases';
import { t } from '@vault/shared';
import { EmptyState, openMenu } from '../../components/ui';
import { useWorkspace, useWorkspaceStore } from '../store';
import { GroupToggle, groupId } from './groups';
import { cell, numOption, type LayoutProps } from './shared';
import { FileLink, ValueView, fileMenu } from './ValueView';

const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|svg|webp|avif|ico|tiff?)$/i;

/** Cover of a card (Obsidian: link/file → image, http(s) URL, "#rrggbb" → colour, text → link path). */
export function useCover(): (row: RowContext, prop: string | null) => { url: string | null; color: string | null } {
  const assets = useWorkspace((s) => s.assets);
  const resolver = useWorkspace((s) => s.resolver);
  useWorkspace((s) => s.contentVersion);
  return (row, prop) => {
    if (!prop) return { url: null, color: null };
    let v: Value | null = null;
    try {
      v = row.getValue(prop);
      while (v instanceof ListValue) v = v.get(0);
    } catch {
      v = null;
    }
    let path: string | null = null;
    if (v instanceof FileValue) path = v.file.path;
    else if (v instanceof LinkValue) path = v.resolve()?.path ?? null;
    else if (v instanceof StringValue) {
      const s = v.data;
      if (/^https?:\/\//.test(s)) return { url: s, color: null };
      if (/^#[a-f\d]{6}$/i.test(s)) return { url: null, color: s };
      path = resolver(s.replace(/^!?\[\[|\]\]$/g, ''), row.file.path) ?? null;
    }
    if (!path || !IMAGE_EXT.test(path)) return { url: null, color: null };
    return { url: assets.get(path) ?? null, color: null };
  };
}

/** One card: cover, then every shown property – the first one is the title. */
export function Card({ row, props, imageProp, fit, ratio, className, label }: { row: RowContext; props: string[]; imageProp: string | null; fit: 'cover' | 'contain'; ratio: number; className: string; label: (id: string) => string }) {
  const store = useWorkspaceStore();
  const cover = useCover()(row, imageProp);
  return (
    <div
      className={className}
      data-path={row.file.path}
      tabIndex={0}
      onClick={(e) => {
        if (e.defaultPrevented || (e.target as HTMLElement).closest('a,input,button')) return;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && (e.currentTarget as HTMLElement).contains(sel.anchorNode)) return;
        store.getState().openFile(row.file.path, { newTab: e.metaKey || e.ctrlKey });
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && store.getState().openFile(row.file.path, { newTab: e.metaKey || e.ctrlKey })}
      onContextMenu={(e) => fileMenu(e, store, row.file.path)}
    >
      {imageProp && (
        <div
          className="base-card-image bases-cards-cover"
          style={{ aspectRatio: `1 / ${ratio}`, backgroundColor: cover.color ?? undefined, backgroundImage: cover.url ? `url("${cover.url.replace(/"/g, '%22')}")` : undefined, backgroundSize: fit }}
        />
      )}
      <div className="base-card-body">
        {props.map((id, i) => {
          const { value, error } = cell(row, id);
          return (
            <div key={id} className={`base-card-field ${i === 0 ? 'base-card-title mod-title' : ''}`} data-property={id}>
              {i > 0 && <span className="faint base-card-label">{label(id)}</span>}
              <span className="base-card-line">{id === 'file.name' ? <FileLink path={row.file.path} /> : <ValueView value={value} error={error} />}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CardsView({ result, label, collapse }: LayoutProps) {
  const { view } = result;
  const imageProp = typeof view.image === 'string' && view.image ? toPropertyId(view.image) : null;
  const size = numOption(view, 'cardSize', 200);
  const ratio = numOption(view, 'imageAspectRatio', 1);
  const fit = view.imageFit === 'contain' ? 'contain' : 'cover';
  const grid = (rows: RowContext[]) => (
    <div className="base-cards" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${size}px, 100%), 1fr))` }}>
      {rows.map((row) => (
        <Card key={row.file.path} row={row} props={result.properties} imageProp={imageProp} fit={fit} ratio={ratio} className="base-card" label={label} />
      ))}
    </div>
  );
  if (!result.rows.length) return <EmptyState title={t('Keine passenden Dateien')} />;
  if (!result.grouped) return grid(result.rows);
  return (
    <>
      {result.groups.map((g, i) => (
        <section key={i} className="base-group">
          <h4>
            <GroupToggle property={label(view.groupBy!.property)} group={g} collapse={collapse} />
          </h4>
          {!collapse.isCollapsed(groupId(g)) && grid(g.rows)}
        </section>
      ))}
    </>
  );
}

/* ---------------- list ---------------- */

const isShown = (v: Value, error: string | null) => !!error || !(v instanceof NullValue || (v instanceof ListValue && v.length() === 0) || (v instanceof StringValue && v.data === ''));

export function ListView({ result, label, collapse }: LayoutProps) {
  const { view } = result;
  const markers = view.markers === 'number' || view.markers === 'none' ? view.markers : 'bullet';
  const indent = !!view.indentProperties;
  const separator = typeof view.separator === 'string' && view.separator !== '' ? view.separator : ', ';
  const props = result.properties;

  const renderProp = (row: RowContext, id: string) => {
    if (id === 'file.name') return <FileLink path={row.file.path} />;
    const { value, error } = cell(row, id);
    if (!isShown(value, error)) return null;
    return <ValueView value={value} error={error} />;
  };

  const item = (row: RowContext, n: number) => {
    const parts = props.map((id) => ({ id, node: renderProp(row, id) })).filter((p) => p.node !== null);
    if (!parts.length) return null;
    if (indent && props[0] !== parts[0].id) return null;
    const marker = markers === 'bullet' ? <span className="list-bullet">-</span> : markers === 'number' ? <span className="list-number">{n}.</span> : null;
    if (indent) {
      const [first, ...rest] = parts;
      return (
        <div className="bases-list-item" key={row.file.path}>
          <div className="bases-list-item-properties">
            <span className="bases-list-property" title={label(first.id)}>
              {marker}
              {first.node}
            </span>
          </div>
          {rest.length > 0 && (
            <div className="bases-list-item-properties nested">
              {rest.map((p) => (
                <span key={p.id} className="bases-list-property" title={label(p.id)}>
                  <span className="list-bullet">-</span>
                  {p.node}
                </span>
              ))}
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="bases-list-item" key={row.file.path}>
        <div className="bases-list-item-properties">
          {parts.map((p, i) => (
            <span key={p.id} className="bases-list-property" title={label(p.id)}>
              {i === 0 ? marker : <span className="bases-list-separator">{separator}</span>}
              {p.node}
            </span>
          ))}
        </div>
      </div>
    );
  };

  const list = (rows: RowContext[]) => {
    let n = 0;
    const items = rows.map((r) => {
      const el = item(r, n + 1);
      if (el) n++;
      return el;
    });
    return <div className={`bases-list base-list markers-${markers}`}>{items}</div>;
  };
  if (!result.rows.length) return <EmptyState title={t('Keine passenden Dateien')} />;
  if (!result.grouped) return list(result.rows);
  return (
    <>
      {result.groups.map((g, i) => (
        <section key={i} className="base-group">
          <h4>
            <GroupToggle property={label(view.groupBy!.property)} group={g} collapse={collapse} />
          </h4>
          {!collapse.isCollapsed(groupId(g)) && list(g.rows)}
        </section>
      ))}
    </>
  );
}

