import { createContext, useContext, useState, type KeyboardEvent } from 'react';
import { Check, Lightbulb, Play, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { t, type ExerciseRunDTO, type UiLeaf, type UiValue } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { AiMarkdown } from '../Markdown';
import type { LearnCtx } from './UiLearn';

/**
 * 2.29 (L-4): a code exercise. The task, an editor with the starting code, "Ausführen" (the code alone) and – in a
 * course – "Prüfen": the server runs it with the exercise's tests from the lesson; passed counts like a passed quiz.
 * "Lösung zeigen" after a failed check. "Hilfe" asks the course's tutor with the task and the code.
 */

/** Where the exercise sits in a course (set by the course view's blocks); null elsewhere: no "Prüfen". */
export const ExerciseHost = createContext<{ vaultId: string; path: string; block: string } | null>(null);

/** Asks the course's tutor (the lesson's "Hilfe" panel listens). */
export const TUTOR_EVENT = 'vault:course-tutor';
export type TutorRequest = { question?: string; answer?: string };

type Leaf = Extract<UiLeaf, { type: 'exercise' }>;
type Saved = { code?: string; passed?: boolean };
type Shown = { out: (ExerciseRunDTO & { passed?: boolean }) | null; failed: boolean; solution: boolean };

/**
 * What the exercise shows (output, a failed check, the solution) outlives the block: saving the code makes the course
 * view render the block anew with the saved state, which would forget it.
 */
const shown = new Map<string, Shown>();
function useShown(id: string): [Shown, (patch: Partial<Shown>) => void] {
  const [s, setS] = useState<Shown>(() => shown.get(id) ?? { out: null, failed: false, solution: false });
  const set = (patch: Partial<Shown>) =>
    setS((prev) => {
      const next = { ...(shown.get(id) ?? prev), ...patch };
      shown.set(id, next);
      return next;
    });
  return [s, set];
}

export function UiExercise({ node, ctx }: { node: Leaf; ctx: LearnCtx }) {
  const host = useContext(ExerciseHost);
  const key = node.var!;
  const saved = (ctx.vars[key] && typeof ctx.vars[key] === 'object' && !Array.isArray(ctx.vars[key]) ? ctx.vars[key] : {}) as Saved;
  const [code, setCode] = useState(saved.code ?? node.code ?? '');
  const [{ out, failed, solution }, show] = useShown(`${host?.vaultId ?? ''}|${host?.path ?? ''}|${host?.block ?? ''}|${key}`);
  const setOut = (o: Shown['out']) => show({ out: o });
  const [busy, setBusy] = useState<'run' | 'check' | null>(null);
  const passed = saved.passed === true;
  const lang = node.lang ?? 'python';
  const keep = (next: Saved) => {
    if (ctx.readOnly) return;
    const p = next.passed ?? passed;
    ctx.set({ [key]: { code: next.code ?? code, passed: p, checked: p, score: p ? 1 : 0, total: 1 } as unknown as UiValue });
  };
  const run = async () => {
    setBusy('run');
    try {
      setOut(await api.exerciseRun({ lang, code }));
      if (code !== saved.code) keep({ code });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const check = async () => {
    if (!host) return;
    setBusy('check');
    try {
      const r = await api.exerciseCheck(host.vaultId, { path: host.path, block: host.block, var: key, code });
      show({ out: r, failed: !r.passed });
      keep({ code, passed: r.passed || passed });
      if (r.passed) toast(r.xp ? t('Bestanden – +{n} XP', { n: r.xp }) : t('Bestanden'), 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  // Tab indents (four spaces), Ctrl/Cmd+Enter runs.
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const s = el.selectionStart;
      const next = `${code.slice(0, s)}    ${code.slice(el.selectionEnd)}`;
      setCode(next);
      requestAnimationFrame(() => el.setSelectionRange(s + 4, s + 4));
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void (host ? check() : run());
    }
  };
  return (
    <div className={`iu-exercise ${passed ? 'is-passed' : ''}`}>
      <div className="iu-exercise-head">
        <span className="iu-label">{node.title ?? t('Übung')}</span>
        <span className="iu-exercise-lang">{lang === 'javascript' ? 'JavaScript' : lang === 'bash' ? 'Bash' : 'Python'}</span>
        {passed && (
          <span className="iu-exercise-done">
            <Check size={13} /> {t('bestanden')}
          </span>
        )}
      </div>
      {node.task && <AiMarkdown text={node.task} />}
      <textarea
        className="iu-exercise-code"
        value={code}
        spellCheck={false}
        aria-label={t('Dein Code')}
        rows={Math.min(24, Math.max(6, code.split('\n').length + 1))}
        readOnly={ctx.readOnly}
        onChange={(e) => setCode(e.target.value)}
        onBlur={() => code !== (saved.code ?? node.code ?? '') && keep({ code })}
        onKeyDown={keys}
      />
      <div className="iu-exercise-actions">
        <button type="button" className="btn small" onClick={() => void run()} disabled={!!busy}>
          <Play size={13} /> {busy === 'run' ? t('Läuft …') : t('Ausführen')}
        </button>
        {host && (
          <button type="button" className="btn small primary" onClick={() => void check()} disabled={!!busy || ctx.readOnly} title={t('Mit den Tests der Übung prüfen (Strg+Enter)')}>
            <ShieldCheck size={13} /> {busy === 'check' ? t('Prüft …') : t('Prüfen')}
          </button>
        )}
        <span className="spacer" />
        {host && (
          <button type="button" className="btn small ghost" onClick={() => window.dispatchEvent(new CustomEvent<TutorRequest>(TUTOR_EVENT, { detail: { question: [node.title, node.task].filter(Boolean).join('\n\n'), answer: code } }))}>
            <Lightbulb size={13} /> {t('Hilfe')}
          </button>
        )}
        {node.solution && (failed || passed) && (
          <button type="button" className="btn small ghost" onClick={() => show({ solution: !solution })} aria-expanded={solution}>
            {solution ? t('Lösung ausblenden') : t('Lösung zeigen')}
          </button>
        )}
        <button
          type="button"
          className="icon-btn small"
          aria-label={t('Startcode wiederherstellen')}
          title={t('Startcode wiederherstellen')}
          onClick={() => {
            setCode(node.code ?? '');
            setOut(null);
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      {out && (
        <div className={`iu-exercise-out ${out.passed === undefined ? '' : out.passed ? 'is-ok' : 'is-bad'}`} role="status">
          {out.passed !== undefined && (
            <b>
              {out.passed ? <Check size={13} /> : <X size={13} />} {out.passed ? t('Alle Tests bestanden') : out.timedOut ? t('Zeit überschritten') : t('Noch nicht – ein Test schlägt fehl')}
            </b>
          )}
          {out.stdout && <pre>{out.stdout}</pre>}
          {out.stderr && <pre className="is-err">{out.stderr}</pre>}
          {!out.stdout && !out.stderr && out.passed === undefined && <span className="faint">{out.timedOut ? t('Zeit überschritten') : t('Keine Ausgabe.')}</span>}
        </div>
      )}
      {solution && node.solution && (
        <pre className="iu-exercise-solution">
          <code>{node.solution}</code>
        </pre>
      )}
    </div>
  );
}
