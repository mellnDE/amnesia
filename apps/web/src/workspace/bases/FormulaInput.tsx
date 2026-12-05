import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { completions, formula, type CompletionItem } from '@vault/bases';
import { t } from '@vault/shared';

const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const KIND_LABEL: Record<CompletionItem['kind'], () => string> = {
  function: () => t('Funktion'),
  method: () => t('Methode'),
  field: () => t('Feld'),
  property: () => t('Eigenschaft'),
  keyword: () => '',
};

/**
 * Text field for formulas and filter expressions with suggestions like Obsidian's formula editor
 * (functions, properties, file./formula./note./this. fields and methods) and a syntax check.
 */
export function FormulaInput({
  value,
  onChange,
  onCommit,
  properties,
  formulas,
  placeholder,
  ariaLabel,
  autoFocus,
  disabled,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Leaving the field or Enter (when no suggestion is open). */
  onCommit?: (v: string) => void;
  properties: string[];
  formulas: string[];
  placeholder?: string;
  ariaLabel: string;
  autoFocus?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<{ from: number; items: CompletionItem[] } | null>(null);
  const [sel, setSel] = useState(0);
  const listId = useRef(`formula-suggest-${Math.random().toString(36).slice(2)}`).current;
  const error = value.trim() ? formula(value).parseError : null;

  const refresh = (text: string, caret: number) => {
    const r = completions(text.slice(0, caret), { properties, formulas });
    setOpen(r.items.length ? r : null);
    setSel(0);
  };

  const apply = (item: CompletionItem) => {
    const el = input.current!;
    const caret = el.selectionStart ?? value.length;
    let from = open!.from;
    let insert = item.label;
    if (item.kind === 'property' && !IDENT.test(item.label)) {
      // Names with spaces etc.: note["Mein Feld"] (replacing a preceding "note." if any).
      const before = value.slice(0, from);
      const owner = /([\p{L}_$][\p{L}\p{N}_$]*)\.$/u.exec(before);
      if (owner && ['note', 'formula'].includes(owner[1])) {
        from -= owner[0].length;
        insert = `${owner[1]}[${JSON.stringify(item.label)}]`;
      } else insert = `note[${JSON.stringify(item.label)}]`;
    }
    const call = item.kind === 'function' || item.kind === 'method';
    const next = value.slice(0, from) + insert + (call ? '()' : '') + value.slice(caret);
    const pos = from + insert.length + (call ? 1 : 0);
    caretAfter.current = { value: next, pos };
    onChange(next);
    if (call) setOpen(null);
    else refresh(next, pos);
  };

  // Put the cursor behind the inserted text as soon as the new value is rendered (before more typing).
  const caretAfter = useRef<{ value: string; pos: number } | null>(null);
  useLayoutEffect(() => {
    const c = caretAfter.current;
    if (!c || c.value !== value || !input.current) return;
    caretAfter.current = null;
    input.current.focus();
    input.current.setSelectionRange(c.pos, c.pos);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listId}-${sel}`)?.scrollIntoView({ block: 'nearest' });
  }, [sel, open, listId]);

  return (
    <div className={`formula-input ${className ?? ''}`}>
      <input
        ref={input}
        className={`input small mono ${error ? 'has-error' : ''}`}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={!!error}
        aria-autocomplete="list"
        aria-expanded={!!open}
        aria-controls={open ? listId : undefined}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          refresh(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === 'ArrowDown') return e.preventDefault(), setSel((s) => (s + 1) % open.items.length);
            if (e.key === 'ArrowUp') return e.preventDefault(), setSel((s) => (s - 1 + open.items.length) % open.items.length);
            if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), apply(open.items[sel]);
            if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), setOpen(null);
          }
          if (e.key === ' ' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            refresh(value, input.current?.selectionStart ?? value.length);
          } else if (e.key === 'Enter') onCommit?.(value);
        }}
        onBlur={() => {
          setOpen(null);
          onCommit?.(value);
        }}
      />
      {open && (
        <ul className="formula-suggest" role="listbox" id={listId}>
          {open.items.map((it, i) => (
            <li
              key={it.label + it.kind}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === sel}
              className={i === sel ? 'selected' : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                apply(it);
              }}
              onMouseEnter={() => setSel(i)}
            >
              <span className="mono">{it.label}{it.kind === 'function' || it.kind === 'method' ? '()' : ''}</span>
              <span className="faint">{it.detail ?? KIND_LABEL[it.kind]()}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="formula-error error-text">{error}</div>}
    </div>
  );
}
