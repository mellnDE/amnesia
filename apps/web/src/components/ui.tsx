import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { create } from 'zustand';
import { Check, X } from 'lucide-react';
import { mustSee, useApp } from '../lib/store';
import { avatarColor, initials, quotedParts } from '../lib/util';
import { api } from '../lib/connection';
import { logoSvg } from '../lib/logo';
import { useLogoAccent } from '../lib/settings';
import { t } from '@vault/shared';
import { focusables, stepIndex, trapTarget } from '../lib/a11y';
import { flipReorder, useReorder } from '../lib/reorder';

/**
 * Tabs that scroll sideways (phones): marks the edges where more tabs lie (`more-left`/`more-right`), the CSS fades
 * them out as a hint to swipe.
 */
export function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      el.classList.toggle('more-left', el.scrollLeft > 2);
      el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);
  return ref;
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

/** Subtle CSS/SVG ornament for empty states in Honey/Leaf/Classic (R7-W07 V1; hidden in Space via CSS). */
function ThemeEmptyEmblem() {
  return (
    <span className="empty-state-emblem" aria-hidden="true">
      <svg className="emblem-honey" width="26" height="22" viewBox="0 0 26 22" fill="none">
        <path d="M7 2l4 2.3v4.6L7 11.2 3 8.9V4.3zM15 2l4 2.3v4.6L15 11.2l-4-2.3V4.3zM11 8.9l4 2.3v4.6l-4 2.3-4-2.3v-4.6z" stroke="currentColor" strokeWidth="1.4" />
      </svg>
      <svg className="emblem-leaf" width="24" height="22" viewBox="0 0 24 22" fill="none">
        <path d="M12 19V7M12 13C7.5 13 5 9.8 5 6c3.8 0 7 2.5 7 7zm0-3c4.2 0 7-3 7-7-3.8 0-7 2.8-7 7z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <svg className="emblem-classic" width="24" height="16" viewBox="0 0 24 16" fill="none">
        <path d="M2 8h6M16 8h6M12 4l4 4-4 4-4-4z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <svg className="emblem-aero" width="24" height="22" viewBox="0 0 24 22" fill="none">
        <circle cx="10" cy="12" r="7" stroke="currentColor" strokeWidth="1.4" />
        <circle cx="19" cy="5" r="3" stroke="currentColor" strokeWidth="1.2" />
        <path d="M7 9.5a3.5 3.5 0 0 1 3-2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/**
 * The one empty state of the app (2.18.1, U-5): an empty list, no search hits, nothing loaded yet. `compact` for
 * lists inside a panel or popover.
 */
export function EmptyState({ icon, title, hint, action, compact }: { icon?: ReactNode; title: ReactNode; hint?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty-state${compact ? ' compact' : ''}`} role="status">
      {!compact && <ThemeEmptyEmblem />}
      {icon && <div className="empty-state-icon" aria-hidden="true">{icon}</div>}
      <div className="empty-state-title">{title}</div>
      {hint && <div className="empty-state-hint">{hint}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

/**
 * Instead of placeholders when the data did not come (Gegenprüfung B, BV-03): a 403/500 or no connection must not
 * leave grey bars shimmering forever.
 */
export function LoadFailed({ onRetry, compact = true }: { onRetry: () => void; compact?: boolean }) {
  return (
    <EmptyState
      compact={compact}
      title={t('Seite konnte nicht geladen werden')}
      action={
        <button type="button" className="btn small" onClick={onRetry}>
          {t('Erneut versuchen')}
        </button>
      }
    />
  );
}

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

/**
 * Placeholders while data loads (2.25.1, B): they take the room the content will take, so nothing below jumps when it
 * arrives. The grey bars fade in only after a moment (a quick answer shows no flash) and shimmer calmly; with reduced
 * motion they stand still. `variant`: `line` (one bar, `width`/`height`), `rows` (list or table rows of `height`),
 * `settings` (setting rows: name, description, control on the right), `chips` (a row of chips).
 */
export function Skeleton({
  variant = 'line',
  count = 1,
  height,
  width,
  className = '',
  label,
}: {
  variant?: 'line' | 'rows' | 'settings' | 'chips';
  count?: number;
  height?: number | string;
  width?: number | string;
  className?: string;
  /** Read by screen readers (default "Lädt …"); `false` for a decorative part inside a busy region. */
  label?: string | false;
}) {
  const items = Array.from({ length: Math.max(1, count) }, (_, i) => i);
  // Slightly different lengths look like text instead of a striped block.
  const len = (i: number, base: number) => `${base - ((i * 17) % 23)}%`;
  const a11y = label === false ? { 'aria-hidden': true as const } : { role: 'status', 'aria-busy': true, 'aria-label': label ?? t('Lädt …') };
  if (variant === 'line') return <span className={`skel skel-bar ${className}`} style={{ width, height }} {...a11y} />;
  return (
    <div className={`skel skel-${variant} ${className}`} {...a11y}>
      {items.map((i) =>
        variant === 'settings' ? (
          <div key={i} className="skel-setting">
            <div className="skel-setting-info">
              <span className="skel-bar" style={{ width: len(i, 42) }} />
              <span className="skel-bar is-sub" style={{ width: len(i, 70) }} />
            </div>
            <span className="skel-bar skel-control" />
          </div>
        ) : variant === 'chips' ? (
          <span key={i} className="skel-bar skel-chip" style={{ width: 64 + ((i * 29) % 40) }} />
        ) : (
          <div key={i} className="skel-row" style={{ height }}>
            <span className="skel-bar" style={{ width: len(i, 60) }} />
          </div>
        ),
      )}
    </div>
  );
}

/** Table rows standing in for rows that are still loading (2.25.1, B); `height` like the real rows. */
export function SkeletonTableRows({ cols, rows = 3, height = 48 }: { cols: number; rows?: number; height?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} className="skel-tr" style={{ height }} aria-hidden="true">
          {Array.from({ length: cols }, (_, c) => (
            <td key={c}>{c < cols - 1 || cols === 1 ? <Skeleton label={false} width={`${70 - ((r * 13 + c * 19) % 35)}%`} /> : null}</td>
          ))}
        </tr>
      ))}
    </>
  );
}

/**
 * Dialog frame. Keyboard (2.18.1, U-6): focus moves into the dialog on open (an `autoFocus` element, else the first
 * field or button), Tab cycles inside it, and on close the focus returns to where it was. Without a title, `label`
 * names the dialog; palettes without either take the placeholder of their search field.
 */
export function Modal({
  title,
  label,
  onClose: close,
  children,
  footer,
  wide,
  size,
  className,
  dirty,
  headerExtra,
}: {
  title?: ReactNode;
  label?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Same as `size="lg"` (kept for the older dialogs). */
  wide?: boolean;
  /**
   * Width step (2.25.1, B): `sm` confirmations and short questions, `md` (default) small forms and pickers, `lg` forms
   * with tabs or many settings, `xl` the settings dialogs with a section list. Full width on phones.
   */
  size?: ModalSize;
  className?: string;
  /** Unsaved input (forms with "Speichern", 2.18.1 W-6): Escape, ✕ and a click beside the dialog ask before discarding. */
  dirty?: boolean;
  /** More in the header between the title and ✕ (2.23, e.g. "Kopieren" of "Code anzeigen"). */
  headerExtra?: ReactNode;
}) {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const asking = useRef(false);
  const onClose = useCallback(() => {
    if (!dirtyRef.current) return close();
    if (asking.current) return;
    asking.current = true;
    void confirm({ title: t('Änderungen verwerfen?'), message: t('Deine Eingaben in diesem Dialog sind noch nicht gespeichert.'), okLabel: t('Verwerfen'), danger: true })
      .then((ok) => ok && close())
      .finally(() => (asking.current = false));
  }, [close]);
  const backdrop = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // The title names the dialog (screen readers, tests: getByRole('dialog', { name })).
  const titleId = useId();
  // The opener, read while rendering: by the time effects run, autoFocus has already moved the focus inside. Opened
  // from a context menu entry (gone after the click), the focus goes back to where the menu came from.
  const [opener] = useState(focusOrigin);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Stacked dialogs (e.g. icon picker above the settings): only the topmost one closes.
      const all = document.querySelectorAll('.modal-backdrop');
      if (all[all.length - 1] !== backdrop.current) return;
      // An open context menu (opened from the dialog) handles Escape itself.
      if (document.querySelector('.context-menu')) return;
      if (e.key !== 'Escape') return;
      // Escape while an entry of the dialog is dragged (presets) cancels only the drag (2.25.1, Prüfbericht Punkt 1).
      if (document.documentElement.hasAttribute('data-reorder-active')) return;
      e.stopPropagation();
      onClose();
    };
    // Tab in the bubble phase: fields that use Tab themselves (completions) prevent the default and keep it.
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const all = document.querySelectorAll('.modal-backdrop');
      // Tab inside an open context menu closes it (handled there, default prevented); otherwise the trap applies.
      if (all[all.length - 1] !== backdrop.current || document.activeElement?.closest('.context-menu')) return;
      trapTab(e);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onTab);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keydown', onTab);
    };
  }, [onClose]);
  useEffect(() => {
    const before = opener;
    const box = dialog.current;
    if (box) {
      if (title === undefined && !label && !box.getAttribute('aria-label')) {
        // Named after the field's placeholder, not its label: the same name on dialog and field would make the field
        // ambiguous (screen readers announce it twice, getByLabel finds both).
        const field = box.querySelector<HTMLInputElement>('input[placeholder], input[aria-label]');
        const name = field?.placeholder?.replace(/\s*…$/, '') || (field?.getAttribute('aria-label') ? `${field.getAttribute('aria-label')} – ${t('Dialog')}` : '');
        if (name) box.setAttribute('aria-label', name);
      }
      // Children with autoFocus (or their own focus code) win; otherwise the first control below the header. On touch
      // screens a text field would pop up the keyboard, so the dialog itself takes the focus there.
      if (!box.contains(document.activeElement)) {
        const first = focusables(box).find((el) => !el.closest('.modal-header'));
        const typing = first?.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]), textarea, [contenteditable="true"]');
        const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
        (first && !(typing && touch) ? first : box).focus({ preventScroll: true });
      }
    }
    return () => {
      // Back to the element that opened the dialog, if it is still there (and nothing else took the focus meanwhile).
      if (before && before.isConnected && (!document.activeElement || document.activeElement === document.body || box?.contains(document.activeElement) || !document.activeElement.isConnected)) {
        before.focus({ preventScroll: true });
      }
    };
    // Only on mount/unmount: the dialog keeps its place in the focus order while its content changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trapTab = (e: KeyboardEvent) => {
    const box = dialog.current;
    if (!box) return;
    const list = focusables(box);
    if (!list.length) {
      e.preventDefault();
      box.focus();
      return;
    }
    const target = trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
    if (target === null) return;
    e.preventDefault();
    list[target].focus();
  };
  return (
    <div ref={backdrop} className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className={`modal size-${size ?? (wide ? 'lg' : 'md')} ${wide || size === 'lg' ? 'wide' : ''} ${className ?? ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title !== undefined ? titleId : undefined}
        aria-label={title === undefined ? label : undefined}
      >
        {title !== undefined && (
          <div className="modal-header">
            <h2 id={titleId}>{title}</h2>
            {headerExtra}
            <button className="icon-btn" onClick={onClose} aria-label={t('Schließen')}>
              <X size={18} />
            </button>
          </div>
        )}
        {children}
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Promise based prompt / confirm                                      */
/* ------------------------------------------------------------------ */

type DialogSpec =
  | { kind: 'prompt'; title: string; label?: string; value?: string; placeholder?: string; okLabel?: string; selectBase?: boolean; password?: boolean; hint?: string; suggestions?: string[]; inputMode?: 'numeric'; multiline?: boolean; allowEmpty?: boolean; maxLength?: number; validate?: (value: string) => string | null; resolve: (v: string | null) => void }
  | { kind: 'confirm'; title: string; message: ReactNode; okLabel?: string; danger?: boolean; resolve: (v: boolean) => void }
  | { kind: 'choice'; title: string; message: ReactNode; choices: ChoiceOption[]; resolve: (v: string | null) => void };

export interface ChoiceOption {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

const useDialogs = create<{ current: DialogSpec | null; set: (d: DialogSpec | null) => void }>((set) => ({ current: null, set: (current) => set({ current }) }));

export function prompt(opts: {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
  okLabel?: string;
  selectBase?: boolean;
  password?: boolean;
  hint?: string;
  /** Autocomplete values (datalist). */
  suggestions?: string[];
  inputMode?: 'numeric';
  /** Text area instead of a single line (Cmd/Ctrl+Enter submits). */
  multiline?: boolean;
  /** An empty value is a valid answer (e.g. to clear a description). */
  allowEmpty?: boolean;
  maxLength?: number;
  /** Checks the (trimmed) value on submit: a message keeps the dialog open and is shown at the field (Q-28). */
  validate?: (value: string) => string | null;
}): Promise<string | null> {
  return new Promise((resolve) => useDialogs.getState().set({ kind: 'prompt', ...opts, resolve }));
}

export function confirm(opts: { title: string; message: ReactNode; okLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => useDialogs.getState().set({ kind: 'confirm', ...opts, resolve }));
}

/** Dialog with several buttons; resolves to the chosen id, or null for Cancel / Esc. */
export function choose(opts: { title: string; message: ReactNode; choices: ChoiceOption[] }): Promise<string | null> {
  return new Promise((resolve) => useDialogs.getState().set({ kind: 'choice', ...opts, resolve }));
}

export function DialogHost() {
  const { current, set } = useDialogs();
  const [value, setValue] = useState('');
  // Message of the prompt's validate (Q-28): the dialog stays open, the field is marked invalid.
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  useEffect(() => {
    if (current?.kind === 'prompt') {
      setValue(current.value ?? '');
      setProblem(null);
      setTimeout(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        const v = current.value ?? '';
        const dot = v.lastIndexOf('.');
        if (current.selectBase && dot > 0) el.setSelectionRange(v.lastIndexOf('/') + 1, dot);
        else el.select();
      }, 10);
    }
  }, [current]);

  if (!current) return null;
  const close = (result: any) => {
    set(null);
    (current.resolve as (v: unknown) => void)(result);
  };

  if (current.kind === 'choice') {
    return (
      <Modal
        title={current.title}
        onClose={() => close(null)}
        footer={
          <>
            <button className="btn" onClick={() => close(null)}>
              {t('Abbrechen')}
            </button>
            {current.choices.map((c) => (
              <button key={c.id} className={`btn ${c.danger ? 'danger solid' : ''} ${c.primary && !c.danger ? 'primary' : ''}`} onClick={() => close(c.id)} autoFocus={c.primary}>
                {c.label}
              </button>
            ))}
          </>
        }
      >
        <div className="modal-body">{current.message}</div>
      </Modal>
    );
  }

  if (current.kind === 'confirm') {
    return (
      <Modal
        title={current.title}
        size="sm"
        onClose={() => close(false)}
        footer={
          <>
            <button className="btn" onClick={() => close(false)}>
              {t('Abbrechen')}
            </button>
            <button className={`btn ${current.danger ? 'danger solid' : 'primary'}`} onClick={() => close(true)} autoFocus>
              {current.okLabel ?? t('OK')}
            </button>
          </>
        }
      >
        <div className="modal-body">{current.message}</div>
      </Modal>
    );
  }

  return (
    <Modal title={current.title} size="sm" onClose={() => close(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!value.trim() && !current.allowEmpty) return;
          const result = current.password ? value : value.trim();
          const msg = current.validate?.(result) ?? null;
          setProblem(msg);
          if (msg) return void inputRef.current?.focus();
          close(result);
        }}
      >
        <div className="modal-body">
          <div className="field" style={{ marginBottom: 0 }}>
            {current.label && (
              <label>
                {quotedParts(current.label).map((p, i) =>
                  p.name ? (
                    <span key={i} className="label-name">
                      {p.text}
                    </span>
                  ) : (
                    p.text
                  ),
                )}
              </label>
            )}
            {current.multiline ? (
              <textarea
                ref={inputRef}
                className="input"
                rows={4}
                value={value}
                maxLength={current.maxLength}
                placeholder={current.placeholder}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
                  }
                }}
                aria-label={current.label ?? current.title}
              />
            ) : (
            <input
              ref={inputRef}
              className="input"
              maxLength={current.maxLength}
              type={current.password ? 'password' : 'text'}
              autoComplete={current.password ? 'off' : undefined}
              value={value}
              placeholder={current.placeholder}
              onChange={(e) => {
                setValue(e.target.value);
                setProblem(null);
              }}
              aria-label={current.label ?? current.title}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? problemId : undefined}
              list={current.suggestions?.length ? 'prompt-suggestions' : undefined}
              inputMode={current.inputMode}
            />
            )}
            {current.suggestions?.length ? (
              <datalist id="prompt-suggestions">
                {current.suggestions.slice(0, 500).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            ) : null}
            {problem && (
              <span id={problemId} className="error-text" role="alert">
                {problem}
              </span>
            )}
            {current.hint && <span className="hint">{current.hint}</span>}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={() => close(null)}>
            {t('Abbrechen')}
          </button>
          <button type="submit" className="btn primary" disabled={!value.trim() && !current.allowEmpty}>
            {current.okLabel ?? t('OK')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Context menu                                                        */
/* ------------------------------------------------------------------ */

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Keyboard shortcut hint shown on the right. */
  hint?: string;
  onClick?: () => void;
  /** Nested entries (opened on hover / click). */
  items?: MenuEntry[];
  /** One of a group of choices (2.19, e.g. the tree's sort order): shown with a check mark when true, read out as checked. */
  checked?: boolean;
  /** The menu stays open after the click (e.g. "Sicht nach oben": the entries slide, see `updateMenu`). */
  keepOpen?: boolean;
  /** Shown right before the label, next to the icon or check mark (2.35: where a model comes from). */
  lead?: ReactNode;
  /** Entries with a key can be dragged among each other when the menu has `onReorder` (2.25.1, AV-05: the views of a base). */
  reorderKey?: string;
}
export type MenuEntry = MenuItem | 'separator' | false | null | undefined;

interface MenuState {
  x: number;
  y: number;
  /** 'end': x is the right edge of the menu (a "…" button at the right of a card). */
  align?: 'start' | 'end';
  items: MenuEntry[];
  /** Moves entry `from` to `to` (indices among the entries with `reorderKey`). */
  onReorder?: (from: number, to: number) => void;
}

const useMenu = create<{ menu: MenuState | null; set: (m: MenuState | null) => void }>((set) => ({
  menu: null,
  set: (menu) => set({ menu }),
}));

/** Where the focus goes back when the menu closes (taken before the menu focuses its first entry). */
let menuReturn: HTMLElement | null = null;

/**
 * How the last input came in. A menu opened by keyboard (context-menu key, Shift+F10, Enter on a button) focuses its
 * first entry; one opened by mouse or touch leaves the focus where it is (an editor keeps its focus, the phone keyboard
 * stays) and takes it only on the first arrow key.
 */
let lastInput: 'pointer' | 'key' = 'pointer';
let menuByKey = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => void (lastInput = 'pointer'), true);
  window.addEventListener('keydown', () => void (lastInput = 'key'), true);
}

/** Opens a context menu at the pointer. Falsy entries are skipped, so callers can use `cond && {...}`. */
export function openMenu(
  e: { clientX: number; clientY: number; align?: 'start' | 'end'; preventDefault?: () => void; stopPropagation?: () => void },
  items: MenuEntry[],
  opts: { onReorder?: (from: number, to: number) => void } = {},
) {
  e.preventDefault?.();
  e.stopPropagation?.();
  if (!useMenu.getState().menu) menuReturn = document.activeElement as HTMLElement | null;
  menuByKey = lastInput === 'key';
  let { clientX: x, clientY: y } = e;
  // A click by keyboard (Enter/Space on a button) has no pointer position: open below the focused element instead of
  // in the top left corner.
  const el = document.activeElement;
  if (x === 0 && y === 0 && el && el !== document.body) {
    const r = el.getBoundingClientRect();
    x = r.left;
    y = r.bottom;
  }
  useMenu.getState().set({ x, y, align: e.align, items, onReorder: opts.onReorder });
}

/** The open (top level) menu element, for `updateMenu`'s slide. */
let menuRoot: HTMLDivElement | null = null;

/**
 * New entries for the open menu at the same place (it stays open). `dropped`: the `reorderKey` of a moved entry – the
 * entries slide to their new places and that one lights up (like the vault cards).
 */
export function updateMenu(items: MenuEntry[], dropped?: string) {
  const { menu, set } = useMenu.getState();
  if (!menu) return;
  const change = () => set({ ...menu, items });
  if (dropped !== undefined && menuRoot?.isConnected) flipReorder(menuRoot, change, { dropped });
  else change();
}

/** The element a dialog should give the focus back to: for an entry of the context menu, where the menu came from. */
function focusOrigin(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement as HTMLElement | null;
  return el?.closest?.('.context-menu') ? menuReturn : el;
}

export function closeMenu() {
  useMenu.getState().set(null);
}

/** Whether a menu is open (for aria-expanded on the button that opened it). */
export const useMenuOpen = () => useMenu((s) => s.menu !== null);

/**
 * Long-press (touch) → context menu. Spread the returned handlers on an element that also has onContextMenu.
 * iOS Safari does not fire `contextmenu` for long presses, so this fills the gap.
 */
export function longPress(handler: (pos: { clientX: number; clientY: number }) => void, ms = 500) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number } | null = null;
  let fired = false;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY };
      fired = false;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        if (navigator.vibrate) navigator.vibrate(10);
        handler({ clientX: start!.x, clientY: start!.y });
      }, ms);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
    },
    // After the menu opened, lifting the finger must not also click the element below it (iOS sends the emulated
    // mousedown/click without a contextmenu event): that would close the menu and open the note (2.18.3, Q-204).
    onTouchEnd: (e: React.TouchEvent) => {
      cancel();
      if (fired) e.preventDefault();
      fired = false;
    },
    onTouchCancel: () => {
      cancel();
      fired = false;
    },
  };
}

/** The items of one menu level (not those of an open submenu). */
function menuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  return menu ? [...menu.querySelectorAll<HTMLButtonElement>(':scope > .menu-row > button[role^="menuitem"]:not(:disabled)')] : [];
}

function MenuList({
  items,
  onDone,
  style,
  menuRef,
  focusFirst,
  onBack,
  onReorder,
}: {
  items: MenuEntry[];
  onDone: () => void;
  style?: React.CSSProperties;
  menuRef?: React.RefObject<HTMLDivElement | null>;
  focusFirst?: boolean;
  onBack?: () => void;
  onReorder?: (from: number, to: number) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [subPos, setSubPos] = useState<{ x: number; y: number } | null>(null);
  // A submenu opened with the keyboard focuses its first entry (with the mouse it only shows).
  const [subByKey, setSubByKey] = useState(false);
  const own = useRef<HTMLDivElement>(null);
  const ref = menuRef ?? own;
  // Entries with a `reorderKey` move like the vault cards (ghost, gap, the others slide); the entry is a button, so
  // a press on it may start the drag (a click without moving still chooses it).
  const reorder = useReorder({ axis: 'y', enabled: !!onReorder, ignore: 'input, textarea, select, a', onReorder: (from, to) => onReorder?.(from, to) });
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      (ref as React.MutableRefObject<HTMLDivElement | null>).current = el;
      reorder.ref(el);
    },
    [ref, reorder.ref],
  );
  const visible = items.filter((i): i is MenuItem | 'separator' => !!i);
  // Collapse duplicate / leading / trailing separators.
  const cleaned = visible.filter((it, i) => it !== 'separator' || (i > 0 && i < visible.length - 1 && visible[i - 1] !== 'separator'));
  useEffect(() => {
    if (focusFirst) menuItems(ref.current)[0]?.focus({ preventScroll: true });
  }, [focusFirst, ref]);
  const openSub = (i: number, row: HTMLElement, byKey: boolean) => {
    const r = row.getBoundingClientRect();
    setOpen(i);
    setSubPos({ x: r.right - 2, y: r.top - 4 });
    setSubByKey(byKey);
  };
  // Arrow keys move through the entries (U-6); right opens a submenu, left goes back to the parent menu.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLElement && e.target.closest('.context-menu') !== e.currentTarget) return;
    const list = menuItems(e.currentTarget);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = stepIndex(at, e.key, list.length, 'vertical');
    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      list[next].focus();
      return;
    }
    const current = at >= 0 ? list[at] : null;
    if (e.key === 'ArrowRight' && current?.getAttribute('aria-haspopup')) {
      e.preventDefault();
      e.stopPropagation();
      const row = current.parentElement as HTMLElement;
      openSub([...e.currentTarget.children].indexOf(row), row, true);
    } else if (e.key === 'ArrowLeft' && onBack) {
      e.preventDefault();
      e.stopPropagation();
      onBack();
    } else if (e.key === 'Tab') {
      // Tab leaves the menu: close it like a click elsewhere.
      e.preventDefault();
      onDone();
    }
  };
  return (
    <div className="context-menu" style={style} ref={setRef} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown} role="menu">
      {cleaned.map((item, i) =>
        item === 'separator' ? (
          <hr key={i} />
        ) : (
          <div key={item.reorderKey !== undefined ? 'r:' + item.reorderKey : i} className="menu-row" data-reorder-key={item.reorderKey} onMouseEnter={(e) => {
            if (item.items) openSub(i, e.currentTarget as HTMLElement, false);
            else setOpen(null);
            // Keyboard focus already in the menu follows the pointer, so only one entry is highlighted.
            const btn = e.currentTarget.querySelector<HTMLButtonElement>(':scope > button');
            if (btn && !btn.disabled && document.activeElement?.closest('.context-menu')) btn.focus({ preventScroll: true });
          }}>
            <button
              role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.checked === undefined ? undefined : item.checked}
              tabIndex={-1}
              aria-haspopup={item.items ? 'menu' : undefined}
              aria-expanded={item.items ? open === i : undefined}
              className={`${item.danger ? 'danger' : ''} ${open === i ? 'open' : ''}`}
              disabled={item.disabled}
              onClick={(e) => {
                if (item.items) {
                  // A click only opens the submenu: hovering has usually opened it already, and toggling it shut
                  // again would hide what the user aimed for. Enter/Space (detail 0) open it and focus the first entry.
                  const byKey = e.detail === 0;
                  const row = e.currentTarget.parentElement as HTMLElement;
                  if (open === i) {
                    if (byKey) menuItems(row.querySelector<HTMLElement>(':scope > .context-menu'))[0]?.focus({ preventScroll: true });
                    return;
                  }
                  openSub(i, row, byKey);
                  return;
                }
                if (!item.keepOpen) onDone();
                item.onClick?.();
              }}
            >
              <span className="menu-icon">{item.checked ? <Check size={15} /> : item.icon}</span>
              {item.lead}
              <span className="menu-label">{item.label}</span>
              {item.hint && <kbd>{item.hint}</kbd>}
              {item.items && <span className="menu-sub">›</span>}
            </button>
            {item.items && open === i && subPos && (
              <SubMenu
                items={item.items}
                at={subPos}
                onDone={onDone}
                focusFirst={subByKey}
                onBack={() => {
                  setOpen(null);
                  ref.current?.children[i]?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
                }}
              />
            )}
          </div>
        ),
      )}
    </div>
  );
}

function SubMenu({ items, at, onDone, focusFirst, onBack }: { items: MenuEntry[]; at: { x: number; y: number }; onDone: () => void; focusFirst?: boolean; onBack: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const narrow = window.innerWidth < 500;
    let x = at.x;
    if (x + r.width > window.innerWidth - 8) x = narrow ? Math.max(8, window.innerWidth - r.width - 8) : at.x - r.width - (ref.current!.parentElement?.getBoundingClientRect().width ?? 0) + 4;
    const y = Math.min(at.y + (narrow ? 32 : 0), window.innerHeight - r.height - 8);
    setPos({ x: Math.max(8, x), y: Math.max(8, y) });
  }, [at]);
  return <MenuList items={items} onDone={onDone} style={{ left: pos.x, top: pos.y }} menuRef={ref} focusFirst={focusFirst} onBack={onBack} />;
}

export function ContextMenuHost() {
  const { menu, set } = useMenu();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!menu) return;
    const close = () => set(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Escape while an entry is dragged cancels only the drag (useReorder), the menu stays.
        if (document.documentElement.hasAttribute('data-reorder-active')) return;
        e.stopPropagation();
        close();
        return;
      }
      // Opened by pointer, the focus stayed outside: the first arrow key enters the menu instead of moving the caret.
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey && !e.ctrlKey && !e.metaKey && !document.activeElement?.closest('.context-menu')) {
        const list = menuItems(ref.current);
        if (!list.length) return;
        e.preventDefault();
        e.stopPropagation();
        list[e.key === 'ArrowDown' ? 0 : list.length - 1].focus({ preventScroll: true });
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('touchstart', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    // Scrolling the page under the menu (wheel; not a chat scrolling on its own while an answer streams): it would
    // hang in the air next to nothing.
    const onWheel = (e: Event) => !(e.target instanceof Node && ref.current?.contains(e.target)) && close();
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    return () => {
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('mousedown', close);
      window.removeEventListener('touchstart', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      // Focus went into the menu; once it is closed, it comes back (keyboard users keep their place).
      if (useMenu.getState().menu) return;
      const before = menuReturn;
      menuReturn = null;
      const now = document.activeElement;
      if (before?.isConnected && before !== document.body && (!now || now === document.body || !!now.closest('.context-menu'))) before.focus({ preventScroll: true });
    };
  }, [menu, set]);

  // Before the first paint: no flash at the previous menu's place.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = menu.align === 'end' ? menu.x - r.width : menu.x;
    setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)) });
  }, [menu]);

  useLayoutEffect(() => {
    menuRoot = menu ? ref.current : null;
  });

  if (!menu) return null;
  return (
    <div onTouchStart={(e) => e.stopPropagation()}>
      <MenuList key={`${menu.x}:${menu.y}`} items={menu.items} onDone={() => set(null)} style={{ left: pos.x, top: pos.y }} menuRef={ref} focusFirst={menuByKey} onReorder={menu.onReorder} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Toasts & avatar                                                     */
/* ------------------------------------------------------------------ */

type ToastItem = ReturnType<typeof useApp.getState>['toasts'][number];

/**
 * The held notices plus those that came in meanwhile (in order); the same array when nothing is new. `known`: the
 * notices there were when holding began – one of them that was not on screen then stays away (Q-188).
 */
export function withNewToasts<T extends { id: number }>(held: T[], live: T[], known?: ReadonlySet<number>): T[] {
  const fresh = live.filter((x) => !known?.has(x.id) && !held.some((h) => h.id === x.id));
  return fresh.length ? [...held, ...fresh] : held;
}

/** At most this many notices on screen, on phones two (2.18.3, Q-188: three covered 40 % of a phone). */
export const MAX_TOASTS = 3;
export const MAX_TOASTS_PHONE = 2;

/**
 * The notices to show (Q-188), in their order: first those that must be seen (a button, an error), the oldest first –
 * the others wait with their time stopped (`mustSee`); the free places get the newest of the rest, older ones of those
 * drop out and run out on their own time. Repeats are merged by `toast()` already.
 */
export function visibleToasts<T extends { id: number; kind?: string; action?: unknown }>(list: T[], max = MAX_TOASTS): T[] {
  const keep = list.filter(mustSee).slice(0, max);
  const room = max - keep.length;
  const rest = room > 0 ? list.filter((x) => !mustSee(x)).slice(-room) : [];
  const ids = new Set([...keep, ...rest].map((x) => x.id));
  return list.filter((x) => ids.has(x.id));
}

const PHONE = '(max-width: 600px)';
const usePhone = () =>
  useSyncExternalStore(
    (cb) => {
      const m = typeof matchMedia === 'function' ? matchMedia(PHONE) : null;
      m?.addEventListener('change', cb);
      return () => m?.removeEventListener('change', cb);
    },
    () => typeof matchMedia === 'function' && matchMedia(PHONE).matches,
    () => false,
  );

/**
 * Notices at the bottom right. Each has a close button (keyboard); while the pointer or the focus is on them they stay
 * (U-6) and go a moment after it leaves. A click on a notice still closes it.
 */
export function Toasts() {
  const live = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismiss);
  const max = usePhone() ? MAX_TOASTS_PHONE : MAX_TOASTS;
  // Snapshot while hovered/focused: notices whose time ran out meanwhile stay until the pointer leaves. What was on
  // screen stays where it is, new notices come below, nothing is left out meanwhile (Q-188).
  const [held, setHeld] = useState<{ list: ToastItem[]; known: Set<number> } | null>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (leave.current && clearTimeout(leave.current)), []);
  const shown = held ? withNewToasts(held.list, live, held.known) : visibleToasts(live, max);
  const shownNow = useRef(shown);
  shownNow.current = shown;
  // The time of a notice that must be seen starts once it is on screen.
  const shownIds = shown.map((x) => x.id).join(',');
  useEffect(() => {
    for (const x of shownNow.current) useApp.getState().shown(x.id);
  }, [shownIds]);
  const hold = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = null;
    setHeld((h) => h ?? { list: shownNow.current, known: new Set(useApp.getState().toasts.map((x) => x.id)) });
  };
  const release = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setHeld(null), 1500);
  };
  // Notices that come in while held are held as well (else they would vanish under the pointer when their time is up).
  useEffect(() => {
    if (held && withNewToasts(held.list, live, held.known) !== held.list) setHeld({ ...held, list: withNewToasts(held.list, live, held.known) });
  }, [live, held]);
  const close = (id: number) => {
    dismiss(id);
    // The last one closed: nothing left to hover (mouseleave may never come), so stop holding.
    setHeld((h) => {
      const rest = h?.list.filter((x) => x.id !== id);
      return h && rest?.length ? { ...h, list: rest } : null;
    });
  };
  return (
    <div
      className="toasts"
      aria-live="polite"
      onMouseEnter={hold}
      onMouseLeave={release}
      onFocus={hold}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && release()}
    >
      {shown.map((x) => (
        <div key={x.id} className={`toast ${x.kind}`} role={x.kind === 'error' ? 'alert' : undefined} onClick={() => close(x.id)}>
          <span className="toast-message">{x.message}</span>
          {x.action && (
            <button
              type="button"
              className="toast-action"
              onClick={(e) => {
                e.stopPropagation();
                close(x.id);
                x.action!.run();
              }}
            >
              {x.action.label}
            </button>
          )}
          <button
            type="button"
            className="toast-close"
            aria-label={t('Hinweis schließen')}
            onClick={(e) => {
              e.stopPropagation();
              close(x.id);
            }}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * User avatar: the uploaded profile picture (always a server-generated WebP, loaded with the
 * session's credentials) or coloured initials as fallback.
 */
export function Avatar({ id, name, size = 26, version = 0 }: { id: string; name: string; size?: number; version?: number }) {
  const src = useAvatarUrl(id, version);
  const style = { background: avatarColor(id), width: size, height: size, fontSize: size * 0.42 };
  if (src) return <img className="avatar avatar-img" src={src} alt={name} title={name} style={style} draggable={false} />;
  return (
    <span className="avatar" title={name} style={style}>
      {initials(name)}
    </span>
  );
}

const avatarCache = new Map<string, Promise<string | null>>();

function useAvatarUrl(userId: string, version: number): string | null {
  const key = `${userId}:${version}`;
  const direct = version > 0 && !api.token ? api.url(api.avatarPath(userId, version)) : null;
  const [url, setUrl] = useState<string | null>(direct);
  useEffect(() => {
    if (!version) return setUrl(null);
    if (!api.token) return setUrl(api.url(api.avatarPath(userId, version)));
    // Native apps: <img> cannot send the bearer token → fetch once and use a blob URL.
    let p = avatarCache.get(key);
    if (!p) {
      p = api
        .blob(api.avatarPath(userId, version))
        .then(({ blob }) => (blob.type === 'image/webp' ? URL.createObjectURL(blob) : null))
        .catch(() => null);
      avatarCache.set(key, p);
    }
    let alive = true;
    void p.then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [key, userId, version]);
  return url;
}

/**
 * Server logo: the admin's custom icon if one is set, otherwise the default logo.
 * Custom icons keep their aspect ratio; only the height is bounded (`customHeight`), the width
 * never exceeds the container – wide logos cannot overflow.
 */
export function Logo({ size = 44, customHeight = size }: { size?: number; customHeight?: number }) {
  const iconVersion = useApp((s) => s.info?.iconVersion ?? 0);
  // Default logo: tinted with the accent colour (inline SVG; the gradient id must be unique per instance).
  const accent = useLogoAccent();
  const gradientId = `logo${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  if (iconVersion) return <img src={api.url(api.iconPath(iconVersion))} alt="" className="logo logo-custom" style={{ maxHeight: customHeight }} draggable={false} />;
  return <span className="logo logo-default" role="img" aria-hidden="true" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: logoSvg(accent, gradientId) }} />;
}
