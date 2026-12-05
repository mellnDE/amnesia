import { useEffect, useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { t, type AiParams } from '@vault/shared';
import { SavedHint, SettingItem, useCommitOnUnmount, useSavedFlash } from '../../components/settings-ui';

/**
 * The save pattern of `TextSetting` for the fields below (W-16): `onChange` may return a promise; `false` or a
 * rejection mean "not saved" (the field shows the stored value again via `revert`), otherwise "Gespeichert" appears.
 * A value already on its way is not sent again – blur and the unmount commit (closing the dialog while the field has
 * the focus) can both run before the parent re-renders with the new value.
 */
function useSave<T>(onChange: (v: T) => unknown): [boolean, (v: T, revert: () => void) => void] {
  const [saved, flash] = useSavedFlash();
  const sending = useRef<string | null>(null);
  const save = (v: T, revert: () => void) => {
    const key = JSON.stringify(v);
    if (key === sending.current) return;
    let result: unknown;
    try {
      result = onChange(v);
    } catch {
      return revert();
    }
    sending.current = key;
    Promise.resolve(result).then(
      (ok) => {
        sending.current = null;
        if (ok === false) revert();
        else flash();
      },
      () => {
        sending.current = null;
        revert();
      },
    );
  };
  return [saved, save];
}

/** Number that may stay empty ("Standard"), committed on blur / Enter. */
export function OptionalNumber({
  name,
  desc,
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
}: {
  name: string;
  desc?: string;
  value: number | null;
  /** May return a promise; `false` (or a rejection) means "not saved". */
  onChange: (v: number | null) => unknown;
  min: number;
  max: number;
  step?: number;
  placeholder?: string;
}) {
  const id = useId();
  const stored = value === null ? '' : String(value);
  const [draft, setDraft] = useState(stored);
  const [saved, save] = useSave(onChange);
  useEffect(() => setDraft(stored), [stored]);
  const revert = () => setDraft(stored);
  const commit = () => {
    const raw = draft.trim().replace(',', '.');
    if (!raw) {
      if (value !== null) save(null, revert);
      return;
    }
    let n = Number(raw);
    if (!Number.isFinite(n)) return revert();
    n = Math.min(max, Math.max(min, step >= 1 ? Math.round(n) : Math.round(n / step) * step));
    n = Number(n.toFixed(4));
    setDraft(String(n));
    if (n !== value) save(n, revert);
  };
  useCommitOnUnmount(() => draft !== stored && commit());
  return (
    <SettingItem name={name} desc={desc} htmlFor={id}>
      <input
        id={id}
        className="input small number-input"
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={placeholder ?? t('Standard')}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <SavedHint shown={saved} />
    </SettingItem>
  );
}

/**
 * A number on a slider that may stay unset ("Standard", 2.21): slider and a small field beside it (typed values
 * still work), the arrow sets it back. The slider shows the middle while unset.
 */
export function OptionalSlider({ name, desc, value, onChange, min, max, step, placeholder }: { name: string; desc?: string; value: number | null; onChange: (v: number | null) => unknown; min: number; max: number; step: number; placeholder?: string }) {
  const id = useId();
  const stored = value === null ? '' : String(value);
  const [draft, setDraft] = useState(stored);
  const [saved, save] = useSave(onChange);
  useEffect(() => setDraft(stored), [stored]);
  const revert = () => setDraft(stored);
  const clamp = (n: number) => Number(Math.min(max, Math.max(min, Math.round(n / step) * step)).toFixed(4));
  const commit = (raw = draft) => {
    const text = raw.trim().replace(',', '.');
    if (!text) return value !== null && save(null, revert);
    const n = Number(text);
    if (!Number.isFinite(n)) return revert();
    const v = clamp(n);
    setDraft(String(v));
    if (v !== value) save(v, revert);
  };
  useCommitOnUnmount(() => draft !== stored && commit());
  const shown = draft.trim() === '' ? null : Number(draft.replace(',', '.'));
  return (
    <SettingItem name={name} desc={desc} htmlFor={id}>
      <div className={`ai-slider ${shown === null ? 'is-unset' : ''}`}>
        <input
          type="range"
          aria-label={t('{name} (Regler)', { name })}
          min={min}
          max={max}
          step={step}
          value={shown !== null && Number.isFinite(shown) ? shown : (min + max) / 2}
          onChange={(e) => setDraft(e.target.value)}
          onPointerUp={(e) => commit((e.target as HTMLInputElement).value)}
          onKeyUp={(e) => commit((e.target as HTMLInputElement).value)}
        />
        <input
          id={id}
          className="input small number-input"
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={draft}
          placeholder={placeholder ?? t('Standard')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit()}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <button type="button" className="icon-btn small ai-slider-reset" title={t('Auf Standard')} aria-label={t('{name} auf Standard', { name })} disabled={value === null} onClick={() => save(null, revert)}>
          <RotateCcw size={13} />
        </button>
      </div>
      <SavedHint shown={saved} />
    </SettingItem>
  );
}

/** Generation parameters; empty fields fall back to the next level. `onChange` may return a promise (see `useSave`). */
export function ParamsEditor({ value, onChange, fallback }: { value: AiParams; onChange: (p: Partial<AiParams>) => unknown; fallback?: Partial<AiParams> }) {
  const ph = (v: number | null | undefined) => (v === null || v === undefined ? t('Standard') : t('Standard ({v})', { v }));
  return (
    <>
      <OptionalSlider name={t('Temperatur')} desc={t('0 = präzise und wiederholbar, höher = kreativer (0–2).')} value={value.temperature} min={0} max={2} step={0.05} placeholder={ph(fallback?.temperature)} onChange={(temperature) => onChange({ temperature })} />
      <OptionalSlider name={t('Top P')} desc={t('Nucleus Sampling (0–1).')} value={value.topP} min={0} max={1} step={0.05} placeholder={ph(fallback?.topP)} onChange={(topP) => onChange({ topP })} />
      <OptionalNumber name={t('Max. Tokens der Antwort')} value={value.maxTokens} min={1} max={1_000_000} placeholder={ph(fallback?.maxTokens)} onChange={(maxTokens) => onChange({ maxTokens })} />
      <OptionalNumber
        name={t('Kontextlänge')}
        desc={t('Tokens, die das Modell sieht; ältere Nachrichten fallen weg. Bei Ollama auch die Größe des Kontextfensters.')}
        value={value.contextLength}
        min={256}
        max={10_000_000}
        placeholder={ph(fallback?.contextLength)}
        onChange={(contextLength) => onChange({ contextLength })}
      />
    </>
  );
}

/** Multi-line text committed on blur (system prompts, banner). `onChange` may return a promise (see `useSave`). */
export function PromptField({ name, desc, value, onChange, placeholder, rows = 4, maxLength = 20_000 }: { name: string; desc?: string; value: string; onChange: (v: string) => unknown; placeholder?: string; rows?: number; maxLength?: number }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [saved, save] = useSave(onChange);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) save(draft, () => setDraft(value));
  };
  useCommitOnUnmount(commit);
  return (
    <SettingItem name={name} desc={desc} htmlFor={id} wide>
      <textarea id={id} className="input prompt-field" rows={rows} maxLength={maxLength} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
      <SavedHint shown={saved} />
    </SettingItem>
  );
}

/** List of short texts, one per line (committed on blur). `onChange` may return a promise (see `useSave`). */
export function LinesField({ name, desc, value, onChange, max, maxLength }: { name: string; desc?: string; value: string[]; onChange: (v: string[]) => unknown; max: number; maxLength: number }) {
  const id = useId();
  const stored = value.join('\n');
  const [draft, setDraft] = useState(stored);
  const [saved, save] = useSave(onChange);
  useEffect(() => setDraft(stored), [stored]);
  const commit = () => {
    const lines = draft
      .split('\n')
      .map((l) => l.trim().slice(0, maxLength))
      .filter(Boolean)
      .slice(0, max);
    if (lines.join('\n') !== stored) save(lines, () => setDraft(stored));
    else setDraft(stored);
  };
  useCommitOnUnmount(() => draft !== stored && commit());
  return (
    <SettingItem name={name} desc={desc} htmlFor={id} wide>
      <textarea id={id} className="input prompt-field" rows={Math.min(8, Math.max(3, value.length + 1))} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
      <SavedHint shown={saved} />
    </SettingItem>
  );
}
