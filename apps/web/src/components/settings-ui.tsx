import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Check, ChevronLeft } from 'lucide-react';

import { t } from '@vault/shared';
import { stepIndex } from '../lib/a11y';
import { confirm, Skeleton } from './ui';

/**
 * Building blocks of the settings dialogs (personal settings and vault settings), modelled after
 * Obsidian: a section list on the left, setting rows with name, description and control.
 */

export interface SettingsSection {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Small group heading above this entry. */
  group?: string;
  /** Indented sub-page of the entry above (2.18.1, U-8: Ask AI → Antworten, Werkzeuge …). */
  sub?: boolean;
  /** A placeholder for an entry that is still loading (2.25.1, B): takes its room, not clickable. */
  pending?: boolean;
}

/**
 * Saves a pending edit when the field disappears without losing focus first (e.g. the dialog is closed
 * with Esc while typing). `commit` may be a new function on every render.
 */
export function useCommitOnUnmount(commit: () => void) {
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => () => latest.current(), []);
}

/** Two-pane layout; on narrow screens the list and the content are shown one after another. */
export function SettingsLayout({ sections, active, onSelect, children, className = '' }: { sections: SettingsSection[]; active: string; onSelect: (id: string) => void; children: ReactNode; className?: string }) {
  const [mobileList, setMobileList] = useState(false);
  return (
    <div className={`settings-layout ${className} ${mobileList ? 'show-list' : ''}`}>
      <nav className="settings-nav" aria-label={t('Bereiche')}>
        {sections.map((s) =>
          s.pending ? (
            <div key={s.id} className={`settings-nav-item is-pending${s.sub ? ' sub' : ''}`} aria-hidden="true">
              <Skeleton label={false} width={14} height={14} />
              <Skeleton label={false} width="55%" />
              {/* A space gives the row the line height of a real entry. */}
              {'\u00a0'}
            </div>
          ) : (
          <div key={s.id}>
            {s.group && <div className="settings-nav-group">{s.group}</div>}
            <button
              type="button"
              className={`settings-nav-item ${active === s.id ? 'active' : ''}${s.sub ? ' sub' : ''}`}
              aria-current={active === s.id ? 'page' : undefined}
              onClick={() => {
                onSelect(s.id);
                setMobileList(false);
              }}
            >
              {s.icon}
              {s.label}
            </button>
          </div>
          ),
        )}
      </nav>
      <div className="settings-content">
        <button type="button" className="btn ghost small settings-back" onClick={() => setMobileList(true)}>
          <ChevronLeft size={15} /> {t('Alle Bereiche')}
        </button>
        {children}
      </div>
    </div>
  );
}

/** One setting: name and description on the left, control on the right (or below with `wide`). */
export function SettingItem({ name, desc, children, wide, htmlFor }: { name: ReactNode; desc?: ReactNode; children?: ReactNode; wide?: boolean; htmlFor?: string }) {
  return (
    <div className={`setting-item ${wide ? 'wide' : ''}`}>
      <div className="setting-info">
        {htmlFor ? (
          <label className="setting-name" htmlFor={htmlFor}>
            {name}
          </label>
        ) : (
          <div className="setting-name">{name}</div>
        )}
        {desc && <div className="setting-desc">{desc}</div>}
      </div>
      {children !== undefined && <div className="setting-control">{children}</div>}
    </div>
  );
}

export function SettingsHeading({ children }: { children: ReactNode }) {
  return <h3 className="settings-heading">{children}</h3>;
}

/** Switch (checkbox with role="switch"), labelled by the setting name. */
export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
    </label>
  );
}

export function ToggleSetting({ name, desc, checked, onChange, disabled }: { name: string; desc?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <SettingItem name={name} desc={desc}>
      <Toggle label={name} checked={checked} onChange={onChange} disabled={disabled} />
    </SettingItem>
  );
}

/**
 * One choice out of a few (2.18.1, U-5): the single segmented control of the app. It replaces `.ai-seg` pills,
 * `.tabs` used as a switch and pairs of primary/plain buttons; a `<select>` stays for about five options or more.
 */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  /** Accessible name of the group. */
  label: string;
  value: T;
  /** Value, label and an optional icon in front of the label. */
  options: { value: T; label: string; icon?: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const current = options.findIndex((o) => o.value === value);
  // Radio group keyboard model: one tab stop, the arrow keys move and choose (U-6).
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Modified arrows (Alt+← back, Cmd+→ …) belong to the browser and the app's hotkeys.
    if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    const next = stepIndex(current, e.key, options.length);
    if (next === null) return;
    e.preventDefault();
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
    if (next !== current) onChange(options[next].value);
  };
  return (
    <div className={`segmented${className ? ` ${className}` : ''}`} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === Math.max(0, current) ? 0 : -1}
          className={o.value === value ? 'active' : undefined}
          title={o.title}
          disabled={disabled}
          onClick={() => o.value !== value && onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SegmentedSetting<T extends string | number>({ name, desc, ...rest }: { name: string; desc?: ReactNode } & Omit<Parameters<typeof Segmented<T>>[0], 'label'>) {
  return (
    <SettingItem name={name} desc={desc}>
      <Segmented label={name} {...rest} />
    </SettingItem>
  );
}

export function SelectSetting<T extends string | number>({
  name,
  desc,
  value,
  options,
  onChange,
  disabled,
}: {
  name: string;
  desc?: ReactNode;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <SettingItem name={name} desc={desc} htmlFor={id}>
      <select
        id={id}
        className="input small"
        value={String(value)}
        disabled={disabled}
        onChange={(e) => {
          const hit = options.find(([v]) => String(v) === e.target.value);
          if (hit) onChange(hit[0]);
        }}
      >
        {options.map(([v, l]) => (
          <option key={String(v)} value={String(v)}>
            {l}
          </option>
        ))}
      </select>
    </SettingItem>
  );
}

/**
 * A brief "Gespeichert" after an instant save (2.18.1, U-1: everything saves instantly). `flash()` shows it for
 * about 1.5 s; `<SavedHint shown={…} />` renders it next to the field.
 */
export function useSavedFlash(ms = 1500): [boolean, () => void] {
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(true);
    timer.current = window.setTimeout(() => setShown(false), ms);
  }, [ms]);
  return [shown, flash];
}

/**
 * The small success text of `useSavedFlash` (a live region, so screen readers announce it too). While empty it is
 * taken out of the layout (`.saved-hint:empty`), so it adds no gap next to the field (N-9), but stays in the DOM:
 * a live region has to exist before its text changes to be announced.
 */
export function SavedHint({ shown }: { shown: boolean }) {
  return (
    <span className={`saved-hint${shown ? ' shown' : ''}`} role="status" aria-live="polite">
      {shown && (
        <>
          <Check size={13} aria-hidden="true" /> {t('Gespeichert')}
        </>
      )}
    </span>
  );
}

/**
 * Text field that saves on blur / Enter (not on every key stroke), only when the value changed and is valid, and
 * then shows "Gespeichert" for a moment.
 *
 * Success contract of `onChange` (2.18.1, W-4): return `true` (or a promise resolving to `true`) once the value is
 * stored; `false`, a rejected promise or a thrown error mean "not saved" – the field then shows the stored value
 * again and no "Gespeichert" appears. `undefined` still counts as success, but only for synchronous local setters
 * that cannot fail; anything that talks to the server must return a real boolean. Empty or otherwise invalid input
 * belongs in `validate`, not in `onChange` (`v.trim() && save(v)` would report an empty value as saved).
 */
export function TextSetting({
  name,
  desc,
  value,
  onChange,
  placeholder,
  disabled,
  list,
  wide,
  validate,
  maxLength,
  type,
  autoComplete,
}: {
  name: string;
  desc?: ReactNode;
  value: string;
  /** `true` / `Promise<true>` = saved; `false` or a rejection = not saved (see above). */
  onChange: (v: string) => unknown;
  placeholder?: string;
  disabled?: boolean;
  /** id of a <datalist> with suggestions. */
  list?: string;
  /** Field below the name in full width (long values like URLs). */
  wide?: boolean;
  /** Invalid values (e.g. an empty name) are not saved; the field falls back to the stored value. */
  validate?: (v: string) => boolean;
  maxLength?: number;
  type?: 'text' | 'url' | 'email';
  autoComplete?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [saved, flash] = useSavedFlash();
  // The value on its way to the server: blur and the unmount commit (closing the dialog while the field has the
  // focus) can both run before the parent re-renders with the new value – that must not save twice.
  const sending = useRef<string | null>(null);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft === value || draft === sending.current) return;
    if (validate && !validate(draft)) return setDraft(value);
    let result: unknown;
    try {
      result = onChange(draft);
    } catch {
      return setDraft(value);
    }
    sending.current = draft;
    Promise.resolve(result).then(
      (ok) => {
        sending.current = null;
        if (ok === false) setDraft(value);
        else flash();
      },
      () => {
        sending.current = null;
        setDraft(value);
      },
    );
  };
  useCommitOnUnmount(commit);
  return (
    <SettingItem name={name} desc={desc} htmlFor={id} wide={wide}>
      <input
        id={id}
        className="input small"
        type={type}
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        list={list}
        maxLength={maxLength}
        autoComplete={autoComplete}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <SavedHint shown={saved} />
    </SettingItem>
  );
}

export function NumberSetting({ name, desc, value, onChange, min, max, step, disabled, unit }: { name: string; desc?: ReactNode; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; disabled?: boolean; unit?: string }) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(draft.replace(',', '.')));
    if (!Number.isFinite(n)) return setDraft(String(value));
    const v = Math.min(max, Math.max(min, n));
    setDraft(String(v));
    if (v !== value) onChange(v);
  };
  useCommitOnUnmount(() => draft !== String(value) && commit());
  return (
    <SettingItem name={name} desc={desc} htmlFor={id}>
      <span className="row" style={{ gap: 6 }}>
        <input
          id={id}
          className="input small number-input"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={step}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {unit && <span className="faint">{unit}</span>}
      </span>
    </SettingItem>
  );
}

/*
 * Unsaved edits inside a settings dialog (2.18.1, W-19): editors with their own "Speichern" (CSS skins and
 * snippets) report a pending draft here, and the dialog around them passes `useAnyUnsaved()` to `Modal dirty`, so
 * closing asks before discarding. Module level, because the editor sits deep below the dialog.
 */
const unsaved = new Set<symbol>();
const unsavedListeners = new Set<() => void>();
const emitUnsaved = () => unsavedListeners.forEach((l) => l());
const subscribeUnsaved = (l: () => void) => {
  unsavedListeners.add(l);
  return () => void unsavedListeners.delete(l);
};

/** Reports a pending, unsaved draft while `dirty` is true (and forgets it on unmount). */
export function useReportUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const id = Symbol('unsaved');
    unsaved.add(id);
    emitUnsaved();
    return () => {
      unsaved.delete(id);
      emitUnsaved();
    };
  }, [dirty]);
}

/** True while any editor below has an unsaved draft (see `useReportUnsaved`). */
export function useAnyUnsaved(): boolean {
  return useSyncExternalStore(subscribeUnsaved, () => unsaved.size > 0);
}

/** Asks "Änderungen verwerfen?" when `dirty` (same question as `Modal dirty`); resolves true to go on. */
export async function confirmDiscard(dirty: boolean): Promise<boolean> {
  if (!dirty) return true;
  return confirm({ title: t('Änderungen verwerfen?'), message: t('Deine Eingaben in diesem Dialog sind noch nicht gespeichert.'), okLabel: t('Verwerfen'), danger: true });
}

/**
 * Stand-in for a page of setting rows while its data loads (2.25.1, B): headings and rows of the usual height, so the
 * page does not start empty and then jump. `groups`: rows per heading.
 */
export function SettingsPageSkeleton({ groups = [5, 3], className = '' }: { groups?: number[]; className?: string }) {
  return (
    <div className={`settings-page-skeleton ${className}`} role="status" aria-busy="true" aria-label={t('Lädt …')}>
      {groups.map((n, i) => (
        <div key={i}>
          <Skeleton label={false} width={120 + ((i * 47) % 70)} height={16} className="skel-heading" />
          <Skeleton variant="settings" count={n} label={false} />
        </div>
      ))}
    </div>
  );
}
