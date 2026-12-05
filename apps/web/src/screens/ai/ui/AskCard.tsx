import { useState } from 'react';
import { CircleCheck, MessageCircleQuestion } from 'lucide-react';
import { t, uiText, type AiAskField, type AiMessageDTO } from '@vault/shared';
import { answerAsk } from '../store';
import { Toggle } from '../../../components/settings-ui';

type Answer = string | number | boolean | string[] | null;

/**
 * The model asks before it goes on (tool `ask_user`, 2.20): a short form in the answer. "Antworten" sends the values and
 * the answer continues; "Überspringen" lets the model assume. Answered, the card stays as a short summary.
 */
export function AskCard({ message }: { message: AiMessageDTO }) {
  const ask = message.extra.pendingAsk!;
  const [values, setValues] = useState<Record<string, Answer>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const done = ask.answer !== undefined || !!ask.skipped;
  // Waiting only while the answer runs (after a reload or stop the question is over).
  const open = !done && message.status === 'streaming';

  if (!open) {
    const parts = ask.skipped ? [] : ask.fields.flatMap((f) => (ask.answer?.[f.id] !== undefined ? [`${f.label}: ${uiText(ask.answer[f.id])}`] : []));
    return (
      <div className="iu-ask-done">
        <CircleCheck size={14} />
        <span>
          {ask.skipped || !done ? t('Rückfrage übersprungen') : t('Beantwortet')}
          {parts.length ? ` · ${parts.join(' · ')}` : ''}
        </span>
      </div>
    );
  }
  const set = (id: string, v: Answer) => {
    setValues((x) => ({ ...x, [id]: v }));
    setError(null);
  };
  const submit = async () => {
    const missing = ask.fields.find((f) => f.required && (values[f.id] === undefined || values[f.id] === '' || (Array.isArray(values[f.id]) && !(values[f.id] as string[]).length)));
    if (missing) return setError(t('Beantworte zuerst „{label}“.', { label: missing.label }));
    setBusy(true);
    await answerAsk(message, values);
    setBusy(false);
  };
  return (
    <div className="iu-card iu-ask" role="group" aria-label={ask.title}>
      <div className="iu-head">
        <MessageCircleQuestion size={15} />
        <span className="iu-title">{ask.title}</span>
        <span className="grow" />
        <span className="iu-badge neutral">{t('wartet')}</span>
      </div>
      {ask.fields.map((f) => (
        <AskField key={f.id} field={f} value={values[f.id]} onChange={(v) => set(f.id, v)} />
      ))}
      {error && <div className="iu-err">{error}</div>}
      <div className="iu-actions">
        <button className="btn small primary" disabled={busy} onClick={() => void submit()}>
          {t('Antwort senden')}
        </button>
        <button className="btn small ghost" disabled={busy} onClick={() => void answerAsk(message, null)}>
          {t('Überspringen')}
        </button>
      </div>
    </div>
  );
}

function AskField({ field: f, value, onChange }: { field: AiAskField; value: Answer | undefined; onChange: (v: Answer) => void }) {
  const id = `ask-${f.id}`;
  const label = (
    <label className="iu-label" htmlFor={id}>
      {f.label}
      {f.required ? ' *' : ''}
    </label>
  );
  if (f.type === 'choice') {
    const chosen = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    return (
      <div className="iu-q">
        <div className="iu-label">
          {f.label}
          {f.required ? ' *' : ''}
        </div>
        <div className="iu-opts" role={f.multi ? 'group' : 'radiogroup'} aria-label={f.label}>
          {(f.options ?? []).map((o) => {
            const on = chosen.includes(o);
            return (
              <button
                key={o}
                type="button"
                role={f.multi ? 'checkbox' : 'radio'}
                aria-checked={on}
                className={`iu-opt ${on ? 'is-on' : ''}`}
                onClick={() => (f.multi ? onChange(on ? chosen.filter((x) => x !== o) : [...chosen, o]) : onChange(on ? null : o))}
              >
                {o}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  if (f.type === 'toggle')
    return (
      <div className="iu-toggle">
        <span>{f.label}</span>
        <Toggle label={f.label} checked={value === true} onChange={onChange} />
      </div>
    );
  return (
    <div className="iu-q">
      {label}
      <input
        id={id}
        className="input"
        type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
        placeholder={f.placeholder}
        maxLength={2000}
        value={value === null || value === undefined ? '' : String(value)}
        onChange={(e) => onChange(f.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)}
      />
    </div>
  );
}
