import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SavedHint, SettingItem, useCommitOnUnmount, useSavedFlash } from '../../../components/settings-ui';

/**
 * Fields of the task editor (2.22). `live`: a new task not stored yet – every change goes to its draft at once;
 * otherwise a text is saved when the field is left (Enter, blur, closing the dialog) and shows "Gespeichert".
 */
export type Commit<T> = (v: T) => boolean | Promise<boolean>;

/** A value typed into a field, committed on leaving it (or at once while `live`). */
export function useField<T>(value: T, commit: Commit<T>, live: boolean) {
  const [draft, setDraft] = useState(value);
  const [saved, flash] = useSavedFlash();
  const sending = useRef<T | null>(null);
  useEffect(() => setDraft(value), [value]);
  const send = (v: T) => {
    if (Object.is(v, value) || Object.is(v, sending.current)) return;
    sending.current = v;
    Promise.resolve(commit(v)).then(
      (ok) => {
        sending.current = null;
        if (!ok) setDraft(value);
        else if (!live) flash();
      },
      () => {
        sending.current = null;
        setDraft(value);
      },
    );
  };
  useCommitOnUnmount(() => !live && send(draft));
  return {
    draft,
    saved,
    change: (v: T) => {
      setDraft(v);
      if (live) send(v);
    },
    commit: () => send(draft),
  };
}

const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === 'Enter' && e.currentTarget.blur();

/** A text, time or date in a setting row. `valid`: an invalid draft is not saved (the field falls back). */
export function FieldSetting({
  name,
  desc,
  value,
  onCommit,
  live,
  type = 'text',
  placeholder,
  maxLength,
  valid,
  width,
  wide,
}: {
  name: string;
  desc?: ReactNode;
  value: string;
  onCommit: Commit<string>;
  live: boolean;
  type?: 'text' | 'time' | 'date';
  placeholder?: string;
  maxLength?: number;
  valid?: (v: string) => boolean;
  width?: number;
  wide?: boolean;
}) {
  const id = useId();
  const f = useField(value, (v) => (valid && !valid(v) ? false : onCommit(v)), live);
  return (
    <SettingItem name={name} desc={desc} htmlFor={id} wide={wide}>
      <input
        id={id}
        className="input small"
        type={type}
        value={f.draft}
        placeholder={placeholder}
        maxLength={maxLength}
        style={width ? { minWidth: 0, width } : undefined}
        onChange={(e) => f.change(e.target.value)}
        onBlur={f.commit}
        onKeyDown={blurOnEnter}
      />
      <SavedHint shown={f.saved} />
    </SettingItem>
  );
}

/** A whole number with an optional unit or a select beside it (`after`). */
export function NumberField({ name, desc, value, onCommit, live, min, max, unit, after, label }: { name: string; desc?: ReactNode; value: number; onCommit: Commit<number>; live: boolean; min: number; max: number; unit?: string; after?: ReactNode; label?: string }) {
  const id = useId();
  const f = useField(String(value), (raw) => {
    const n = Math.round(Number(raw.replace(',', '.')));
    if (!raw.trim() || !Number.isFinite(n)) return false;
    return onCommit(Math.min(max, Math.max(min, n)));
  }, live);
  return (
    <SettingItem name={name} desc={desc} htmlFor={id}>
      <span className="row" style={{ gap: 6 }}>
        <input id={id} className="input small number-input" type="number" inputMode="numeric" min={min} max={max} value={f.draft} aria-label={label} onChange={(e) => f.change(e.target.value)} onBlur={f.commit} onKeyDown={blurOnEnter} />
        {unit && <span className="faint">{unit}</span>}
        {after}
      </span>
      <SavedHint shown={f.saved} />
    </SettingItem>
  );
}

/** The task's prompt (a textarea in full width). */
export function PromptSetting({ name, desc, value, onCommit, live, maxLength, placeholder }: { name: string; desc?: ReactNode; value: string; onCommit: Commit<string>; live: boolean; maxLength: number; placeholder?: string }) {
  const id = useId();
  const f = useField(value, (v) => (v.trim() || live ? onCommit(v) : false), live);
  return (
    <SettingItem name={name} desc={desc} htmlFor={id} wide>
      <textarea id={id} className="input prompt-field" rows={6} maxLength={maxLength} value={f.draft} placeholder={placeholder} onChange={(e) => f.change(e.target.value)} onBlur={f.commit} />
      <SavedHint shown={f.saved} />
    </SettingItem>
  );
}
