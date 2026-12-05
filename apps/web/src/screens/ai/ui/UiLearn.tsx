import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, GripVertical, ChevronLeft, ChevronRight, ImageOff, Lock, Pause, Play, Plus, RotateCcw, Star, Trash2, X } from 'lucide-react';
import {
  t,
  uiCardsDeck,
  uiCardsMark,
  uiCardsRestart,
  uiCardsState,
  uiClock,
  uiImageProtected,
  uiImageSource,
  uiLabel,
  uiListAdd,
  uiListBlank,
  uiListItems,
  uiListMove,
  uiListRemove,
  uiListSet,
  uiCloze,
  uiQuizAccepted,
  uiQuizAnswered,
  uiQuizCheck,
  uiQuizCheckOne,
  uiQuizKey,
  uiQuizKind,
  uiQuizMatchChoices,
  uiQuizNext,
  uiQuizOptions,
  uiQuizOrderStart,
  uiQuizPick,
  uiQuizPoints,
  uiQuizRetry,
  uiQuizScore,
  uiQuizSet,
  uiQuizSlots,
  uiQuizState,
  uiQuizTextRight,
  uiShuffled,
  uiTimerElapsed,
  uiTimerLength,
  uiTimerPause,
  uiTimerReset,
  uiTimerStart,
  uiTimerState,
  uiTimerTick,
  uiText,
  type AiAttachment,
  type ProtectionDTO,
  type UiLeaf,
  type UiListColumn,
  type UiQuizState,
  type UiNode,
  type UiValue,
  type UiVars,
  type VaultDTO,
} from '@vault/shared';
import { api } from '../../../lib/connection';
import { parseRoute } from '../../../lib/router';
import { moveIndex, useReorder } from '../../../lib/reorder';

/**
 * Image and learning components of interactive views (2.20): image, quiz, flashcard, timer, carousel and the editable
 * list. The logic is pure (`ai-ui-learn.ts`, shared with the HTML export); here only the React side.
 */

/** What a component needs of its view. */
export interface LearnCtx {
  vars: UiVars;
  set: (patch: Record<string, UiValue>) => void;
  readOnly: boolean;
}

type Leaf<T extends UiLeaf['type']> = Extract<UiLeaf, { type: T }>;

/* ---------------- image ---------------- */

/** Files of the chat a view is shown in (pictures of the image tool, uploads); null outside a chat (notes, gallery). */
export const UiChatFiles = createContext<AiAttachment[] | null>(null);

const CACHE_MS = 15_000;
let vaultsCache: { at: number; p: Promise<VaultDTO[]> } | null = null;
const protCache = new Map<string, { at: number; p: Promise<ProtectionDTO[]> }>();
const blobCache = new Map<string, Promise<string>>();

const vaultList = () => {
  if (!vaultsCache || Date.now() - vaultsCache.at > CACHE_MS) {
    vaultsCache = { at: Date.now(), p: api.vaults() };
    vaultsCache.p.catch(() => (vaultsCache = null));
  }
  return vaultsCache.p;
};
const protectionsOf = (id: string) => {
  const hit = protCache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p;
  const p = api.protections(id);
  protCache.set(id, { at: Date.now(), p });
  p.catch(() => protCache.delete(id));
  return p;
};
const blobOf = (path: string) => {
  let p = blobCache.get(path);
  if (!p) {
    p = api.blob(path).then(({ blob }) => {
      if (!blob.type.startsWith('image/')) throw new Error('not an image');
      return URL.createObjectURL(blob);
    });
    blobCache.set(path, p);
    p.catch(() => blobCache.delete(path));
    if (blobCache.size > 100) blobCache.delete(blobCache.keys().next().value!);
  }
  return p;
};

type ImageLoad = { url: string } | { error: string; locked?: boolean } | null;

/**
 * The address of a picture, loaded with the viewer's session: vault files through the vault's raw route (its read
 * rights), never from a read-protected area – also not when this session unlocked it (a view can be shared and sent);
 * chat files through `/ai/files` (only the viewer's own).
 */
async function resolveImage(src: string, files: AiAttachment[] | null): Promise<ImageLoad> {
  const s = uiImageSource(src);
  if (s.kind === 'data') return { url: s.src };
  if (s.kind === 'remote') return { error: t('Bild von fremder Adresse nicht erlaubt') };
  if (s.kind === 'invalid') return { error: s.reason === 'size' ? t('Bild zu groß') : t('Bildquelle nicht erlaubt') };
  if (s.kind === 'chat') return { url: await blobOf(api.aiFilePath(s.id)) };
  if (s.kind === 'file' && files) {
    const name = s.path.split('/').pop()!;
    const f = files.find((a) => a.kind === 'image' && (a.name === s.path || a.name === name));
    if (f) return { url: await blobOf(api.aiFilePath(f.id)) };
  }
  const vaults = await vaultList();
  let vault: VaultDTO | undefined;
  if (s.kind === 'vault') {
    const want = s.vault.normalize('NFC').toLowerCase();
    const hits = vaults.filter((v) => v.name.normalize('NFC').toLowerCase() === want);
    if (hits.length !== 1) return { error: t('Vault „{name}“ nicht gefunden', { name: s.vault }) };
    vault = hits[0];
  } else {
    const r = parseRoute(location.hash);
    vault = (r.name === 'vault' || r.name === 'course' ? vaults.find((v) => v.id === r.vaultId) : undefined) ?? (vaults.length === 1 ? vaults[0] : undefined);
    if (!vault) return { error: t('Bild nicht gefunden') };
  }
  if (uiImageProtected(s.path, await protectionsOf(vault.id))) return { error: t('Geschützte Bilder werden nicht angezeigt'), locked: true };
  return { url: await blobOf(api.rawPath(vault.id, s.path)) };
}

export function UiImage({ node, vars }: { node: Leaf<'image'>; vars: UiVars }) {
  const files = useContext(UiChatFiles);
  const src = uiLabel(node.src, vars);
  const alt = uiLabel(node.alt, vars);
  const [load, setLoad] = useState<ImageLoad>(null);
  const names = files?.map((f) => `${f.id}:${f.name}`).join('|') ?? '';
  useEffect(() => {
    let alive = true;
    setLoad(null);
    resolveImage(src, files).then(
      (r) => alive && setLoad(r),
      () => alive && setLoad({ error: t('Bild nicht gefunden') }),
    );
    return () => {
      alive = false;
    };
    // `names` stands for the files (a new array on every render of the chat).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, names]);
  const caption = node.caption ? uiLabel(node.caption, vars) : '';
  return (
    // `width`: the width shown (also for a small picture), never wider than the card.
    <figure className={`iu-image ${node.width ? 'has-width' : ''}`} style={node.width ? { width: node.width } : undefined}>
      {load && 'url' in load ? (
        <img src={load.url} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setLoad({ error: t('Bild nicht gefunden') })} />
      ) : (
        <div className={`iu-image-ph ${load ? 'is-error' : 'is-loading'}`} role="img" aria-label={alt}>
          {load && 'error' in load ? (
            <>
              {load.locked ? <Lock size={18} /> : <ImageOff size={18} />}
              <span>{alt}</span>
              <small>{load.error}</small>
            </>
          ) : (
            <span className="faint">{t('Lädt Bild …')}</span>
          )}
        </div>
      )}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/* ---------------- quiz ---------------- */

type QuizQ = Leaf<'quiz'>['questions'][number];

/** Points as shown: whole numbers plain, parts with one decimal ("2,5"). */
export const quizPoints = (n: number) => (Number.isInteger(n) ? String(n) : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));

export function UiQuiz({ node, ctx }: { node: Leaf<'quiz'>; ctx: LearnCtx }) {
  const key = node.var!;
  const qs = node.questions;
  const step = node.mode === 'step';
  const st = uiQuizState(ctx.vars[key], qs.length);
  // The pass mark goes along (a course marks the lesson as done with it).
  const save = (next: UiQuizState) => ctx.set({ [key]: { ...next, ...(node.pass !== undefined ? { pass: node.pass } : {}) } as unknown as UiValue });
  const result = st.checked ? uiQuizScore(qs, st.answers, st.texts) : null;
  const [id] = useState(() => `iu-quiz-${Math.random().toString(36).slice(2, 8)}`);
  const [review, setReview] = useState(false);
  const seed = (qi: number) => `${key}:${qi}:${qs[qi].question || qs[qi].text || ''}`;
  const pass = node.pass ?? 0.6;
  const answered = qs.filter((q, i) => uiQuizAnswered(q, st.answers[i], st.texts[i])).length;
  const one = (qi: number, onEnter?: () => void) => (
    <QuizQuestion key={qi} q={qs[qi]} qi={qi} n={step ? null : qi + 1} st={st} seed={seed(qi)} name={`${id}-${qi}`} shuffle={!!node.shuffle} ctx={ctx} save={save} onEnter={onEnter} />
  );

  // The result: points, share, passed or not; wrong ones again or all from the start.
  const summary = result && (
    <div className="iu-quiz-result">
      <div className="iu-quiz-result-score">
        <b role="status">{t('{n} von {total} Punkten', { n: quizPoints(result.score), total: result.total })}</b>
        <span className={result.score / result.total >= pass ? 'is-pass' : 'is-fail'}>
          {Math.round((result.score / result.total) * 100)} % · {result.score / result.total >= pass ? t('Bestanden') : t('Noch nicht bestanden')}
        </span>
      </div>
      <ol className="iu-quiz-dots" aria-label={t('Ergebnis je Frage')}>
        {result.points.map((p, i) => (
          <li key={i} className={p === 1 ? 'is-right' : p > 0 ? 'is-part' : 'is-wrong'} title={`${i + 1}: ${quizPoints(p)}`}>
            {i + 1}
          </li>
        ))}
      </ol>
      <div className="iu-quiz-foot-btns">
        {step && (
          <button type="button" className="btn small" onClick={() => setReview(!review)}>
            {review ? t('Antworten ausblenden') : t('Antworten ansehen')}
          </button>
        )}
        {result.right.some((r) => !r) && (
          <button type="button" className="btn small primary" disabled={ctx.readOnly} onClick={() => (setReview(false), save(uiQuizRetry(qs, st, true)))}>
            {t('Falsche wiederholen')}
          </button>
        )}
        <button type="button" className="btn small" disabled={ctx.readOnly} onClick={() => (setReview(false), save(uiQuizRetry(qs, st, false)))}>
          <RotateCcw size={13} /> {t('Neu starten')}
        </button>
      </div>
    </div>
  );

  if (step) {
    const at = Math.min(st.at, qs.length - 1);
    // The result after the last question's feedback ("Ergebnis zeigen").
    const done = st.checked && st.at >= qs.length;
    const shown = st.seen.filter(Boolean).length;
    const seen = st.seen[at];
    const check = () => {
      if (!seen && uiQuizAnswered(qs[at], st.answers[at], st.texts[at])) save(uiQuizCheckOne(qs, uiQuizFill(qs, st, at, seed(at)), at));
    };
    const last = st.seen.filter((s, i) => !s && i !== at).length === 0;
    return (
      <div className="iu-quiz is-step">
        {node.title && <div className="iu-subcard-title">{uiLabel(node.title, ctx.vars)}</div>}
        {done ? (
          <>
            {summary}
            {review && <ol className="iu-quiz-list">{qs.map((_, qi) => one(qi))}</ol>}
          </>
        ) : (
          <>
            <div className="iu-quiz-stephead">
              <span>{t('Frage {n} von {total}', { n: at + 1, total: qs.length })}</span>
              <span className="faint">{t('{n} beantwortet', { n: shown })}</span>
            </div>
            <div className="iu-progress-bar" role="progressbar" aria-label={t('Fortschritt')} aria-valuemin={0} aria-valuemax={qs.length} aria-valuenow={shown}>
              <div style={{ width: `${(shown / qs.length) * 100}%` }} />
            </div>
            <ol className="iu-quiz-list">{one(at, seen ? () => save(uiQuizNext(qs, st)) : check)}</ol>
            <div className="iu-quiz-foot">
              <span />
              {seen ? (
                <button type="button" className="btn small primary" disabled={ctx.readOnly} onClick={() => save(uiQuizNext(qs, st))}>
                  {st.checked || last ? t('Ergebnis zeigen') : t('Weiter')} <ChevronRight size={14} />
                </button>
              ) : (
                <button type="button" className="btn small primary" disabled={ctx.readOnly || !uiQuizAnswered(qs[at], st.answers[at], st.texts[at]) && uiQuizKind(qs[at]) !== 'order'} onClick={check}>
                  {t('Prüfen')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="iu-quiz">
      {node.title && <div className="iu-subcard-title">{uiLabel(node.title, ctx.vars)}</div>}
      <ol className="iu-quiz-list">{qs.map((_, qi) => one(qi))}</ol>
      {result ? (
        summary
      ) : (
        <div className="iu-quiz-foot">
          <span className="faint">{t('{n} von {total} beantwortet', { n: answered, total: qs.length })}</span>
          <button
            type="button"
            className="btn small primary"
            disabled={ctx.readOnly || !answered}
            onClick={() => save(uiQuizCheck(qs, qs.reduce((s, _, i) => uiQuizFill(qs, s, i, seed(i)), st)))}
          >
            {t('Auswerten')}
          </button>
        </div>
      )}
    </div>
  );
}

/** An `order` question the reader left as it started counts with its starting order. */
function uiQuizFill(qs: QuizQ[], st: UiQuizState, qi: number, seed: string): UiQuizState {
  const q = qs[qi];
  if (uiQuizKind(q) !== 'order' || st.answers[qi]?.length === (q.items?.length ?? 0)) return st;
  return uiQuizSet(st, qi, { answers: uiQuizOrderStart(q, seed) });
}



/**
 * The order question's list (2.28): dragged like the other sortable lists (lib/reorder.ts – same ghost, gap, slide
 * and touch hold); the arrows and Alt+↑/↓ move with the same slide. Locked once checked.
 */
function OrderList({ items, arranged, seen, locked, onChange }: { items: string[]; arranged: number[]; seen: boolean; locked: boolean; onChange: (next: number[]) => void }) {
  const reorder = useReorder({ axis: 'y', enabled: !locked, onReorder: (from, to) => onChange(moveIndex(arranged, from, to)) });
  const move = (pos: number, by: number) => {
    const to = pos + by;
    if (locked || to < 0 || to >= arranged.length) return;
    reorder.animate(() => onChange(moveIndex(arranged, pos, to)));
  };
  return (
    <ol className={`iu-quiz-order ${locked ? '' : 'is-sortable'}`} ref={reorder.ref}>
      {arranged.map((item, pos) => (
        <li
          key={item}
          data-reorder-key={item}
          className={seen ? (item === pos ? 'is-correct' : 'is-miss') : ''}
          tabIndex={locked ? undefined : 0}
          aria-label={locked ? undefined : t('{name}, Stelle {n} – mit Alt+Pfeil verschieben', { name: items[item], n: pos + 1 })}
          onKeyDown={(e) => {
            if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault();
              move(pos, e.key === 'ArrowUp' ? -1 : 1);
            }
          }}
        >
          {!locked && <GripVertical size={14} className="iu-quiz-order-grip" aria-hidden />}
          <span className="iu-quiz-order-no">{pos + 1}</span>
          <span className="iu-quiz-order-text">{items[item]}</span>
          {seen ? (
            item === pos ? <Check size={14} aria-label={t('richtig')} /> : <small className="faint">{t('gehört an Stelle {n}', { n: item + 1 })}</small>
          ) : (
            <span className="iu-quiz-order-btns">
              <button type="button" className="icon-btn small" aria-label={t('Nach oben: {name}', { name: items[item] })} disabled={locked || pos === 0} onClick={() => move(pos, -1)}>
                <ArrowUp size={14} />
              </button>
              <button type="button" className="icon-btn small" aria-label={t('Nach unten: {name}', { name: items[item] })} disabled={locked || pos === arranged.length - 1} onClick={() => move(pos, 1)}>
                <ArrowDown size={14} />
              </button>
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
function QuizQuestion(props: { q: QuizQ; qi: number; n: number | null; st: UiQuizState; seed: string; name: string; shuffle: boolean; ctx: LearnCtx; save: (s: UiQuizState) => void; onEnter?: () => void }) {
  const { q, qi, n, st, seed, name, shuffle, ctx, save, onEnter } = props;
  const kind = uiQuizKind(q);
  const seen = st.seen[qi];
  const points = seen ? uiQuizPoints(q, st.answers[qi], st.texts[qi]) : null;
  const locked = ctx.readOnly || seen;
  const [hint, setHint] = useState(false);
  const label = `${name}-label`;
  const enter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && onEnter && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onEnter();
    }
  };
  let body: ReactNode = null;
  let solution: string | null = null;

  if (kind === 'choice' || kind === 'truefalse') {
    const options = uiQuizOptions(q, t('Wahr'), t('Falsch'));
    const { correct, multiple } = uiQuizKey(q);
    const order = shuffle && kind === 'choice' ? uiShuffled(options.length, seed) : options.map((_, i) => i);
    const picked = st.answers[qi] ?? [];
    body = (
      <div className={`iu-quiz-opts ${kind === 'truefalse' ? 'is-tf' : ''}`}>
        {order.map((oi) => {
          const on = picked.includes(oi);
          const mark = seen ? (correct.includes(oi) ? 'is-correct' : on ? 'is-miss' : '') : '';
          return (
            <label key={oi} className={`iu-quiz-opt ${on ? 'is-on' : ''} ${mark}`}>
              <input type={multiple ? 'checkbox' : 'radio'} name={name} checked={on} disabled={locked} onChange={() => save(uiQuizPick(st, qi, oi, multiple))} onKeyDown={enter} />
              <span>{options[oi]}</span>
              {mark === 'is-correct' && <Check size={14} aria-label={t('richtig')} />}
              {mark === 'is-miss' && <X size={14} aria-label={t('falsch')} />}
            </label>
          );
        })}
      </div>
    );
  } else if (kind === 'input') {
    const accepted = uiQuizAccepted(q);
    body = (
      <input
        className={`iu-quiz-input ${seen ? (points === 1 ? 'is-correct' : 'is-miss') : ''}`}
        aria-labelledby={label}
        placeholder={t('Antwort eintippen')}
        value={st.texts[qi]?.[0] ?? ''}
        disabled={locked}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => save(uiQuizSet(st, qi, { texts: [e.target.value] }))}
        onKeyDown={enter}
      />
    );
    if (seen && points !== 1) solution = accepted[0] ?? null;
  } else if (kind === 'cloze') {
    const parts = uiCloze(q.text ?? '');
    let gap = -1;
    const wrong: string[] = [];
    body = (
      <p className="iu-cloze">
        {parts.map((p, pi) => {
          if (typeof p === 'string') return <span key={pi}>{uiLabel(p, ctx.vars)}</span>;
          const g = ++gap;
          const value = st.texts[qi]?.[g] ?? '';
          const right = seen ? uiQuizTextRight(value, p.accept, { exact: q.exact }) : null;
          if (seen && !right) wrong.push(p.accept[0]);
          return (
            <input
              key={pi}
              className={`iu-cloze-gap ${right === null ? '' : right ? 'is-correct' : 'is-miss'}`}
              aria-label={t('Lücke {n}', { n: g + 1 })}
              style={{ width: `${Math.max(5, Math.min(22, Math.max(...p.accept.map((a) => a.length)) + 2))}ch` }}
              value={value}
              disabled={locked}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                const texts = Array.from({ length: uiQuizSlots(q) }, (_, i) => st.texts[qi]?.[i] ?? '');
                texts[g] = e.target.value;
                save(uiQuizSet(st, qi, { texts }));
              }}
              onKeyDown={enter}
            />
          );
        })}
      </p>
    );
    if (wrong.length) solution = wrong.join(' · ');
  } else if (kind === 'order') {
    const items = q.items ?? [];
    const arranged = st.answers[qi]?.length === items.length ? st.answers[qi] : uiQuizOrderStart(q, seed);
    body = <OrderList items={items} arranged={arranged} seen={!!seen} locked={locked} onChange={(next) => save(uiQuizSet(st, qi, { answers: next }))} />;
  } else {
    const pairs = q.pairs ?? [];
    const choices = uiQuizMatchChoices(q, seed);
    const picked = Array.from({ length: pairs.length }, (_, i) => st.answers[qi]?.[i] ?? -1);
    body = (
      <div className="iu-quiz-match">
        {pairs.map((p, i) => {
          const right = seen ? picked[i] >= 0 && pairs[picked[i]]?.right === p.right : null;
          return (
            <label key={i} className={`iu-quiz-match-row ${right === null ? '' : right ? 'is-correct' : 'is-miss'}`}>
              <span>{p.left}</span>
              <select
                value={picked[i]}
                disabled={locked}
                onChange={(e) => {
                  const next = picked.slice();
                  next[i] = Number(e.target.value);
                  save(uiQuizSet(st, qi, { answers: next }));
                }}
              >
                <option value={-1}>{t('wählen …')}</option>
                {choices.map((c) => (
                  <option key={c} value={c}>
                    {pairs[c].right}
                  </option>
                ))}
              </select>
              {right === false && <small className="faint">→ {p.right}</small>}
            </label>
          );
        })}
      </div>
    );
  }

  const title = q.question || (kind === 'cloze' ? t('Fülle die Lücken.') : '');
  return (
    <li className={`iu-quiz-q ${points === null ? '' : points === 1 ? 'is-right' : points > 0 ? 'is-part' : 'is-wrong'}`} role="group" aria-labelledby={label}>
      <div className="iu-quiz-qtext" id={label}>
        {n !== null && <span className="iu-quiz-no">{n}.</span>} {uiLabel(title, ctx.vars)}
        {(kind === 'choice' && uiQuizKey(q).multiple) && <small className="faint"> {t('(mehrere richtig)')}</small>}
        {kind === 'order' && <small className="faint"> {t('(in die richtige Reihenfolge bringen)')}</small>}
        {kind === 'match' && <small className="faint"> {t('(zuordnen)')}</small>}
      </div>
      {body}
      {q.hint && !seen && (
        <div className="iu-quiz-hint">
          {hint ? (
            <span className="faint">{uiLabel(q.hint, ctx.vars)}</span>
          ) : (
            <button type="button" className="btn ghost small" onClick={() => setHint(true)}>
              {t('Tipp anzeigen')}
            </button>
          )}
        </div>
      )}
      {points !== null && (
        <div className="iu-quiz-explain">
          <b>{points === 1 ? t('Richtig') : points > 0 ? t('Teilweise richtig ({n} von 1 Punkt)', { n: quizPoints(Math.round(points * 100) / 100) }) : t('Leider falsch')}</b>
          {solution ? <> – {t('Richtig wäre: {answer}', { answer: solution })}</> : null}
          {q.explain ? <div>{uiLabel(q.explain, ctx.vars)}</div> : null}
        </div>
      )}
    </li>
  );
}

/* ---------------- flashcards ---------------- */

export function UiFlashcards({ node, ctx }: { node: Leaf<'flashcard'>; ctx: LearnCtx }) {
  const key = node.var!;
  const st = uiCardsState(ctx.vars[key], node.cards.length);
  const deck = uiCardsDeck(st, !!node.shuffle, key);
  const [flipped, setFlipped] = useState(false);
  const save = (next: typeof st) => {
    setFlipped(false);
    ctx.set({ [key]: { ...next } as unknown as UiValue });
  };
  const through = st.index >= deck.length;
  const card = through ? -1 : deck[st.index];
  const c = card >= 0 ? node.cards[card] : null;
  return (
    <div className="iu-cards">
      {node.title && <div className="iu-subcard-title">{uiLabel(node.title, ctx.vars)}</div>}
      <div className="iu-cards-head">
        <span>{through ? t('Fertig') : t('Karte {n} von {total}', { n: st.index + 1, total: deck.length })}</span>
        <span className="faint">
          {t('Gewusst {n}', { n: st.known.length })} · {t('Noch üben {n}', { n: st.unknown.length })}
        </span>
      </div>
      <div className="iu-progress-bar" role="progressbar" aria-label={t('Fortschritt')} aria-valuemin={0} aria-valuemax={deck.length} aria-valuenow={Math.min(st.index, deck.length)}>
        <div style={{ width: `${(Math.min(st.index, deck.length) / Math.max(1, deck.length)) * 100}%` }} />
      </div>
      {c ? (
        <>
          <button type="button" className={`iu-card-face ${flipped ? 'is-back' : ''}`} aria-label={flipped ? t('Rückseite, zum Umdrehen klicken') : t('Vorderseite, zum Umdrehen klicken')} onClick={() => setFlipped(!flipped)}>
            <small className="faint">{flipped ? t('Rückseite') : t('Vorderseite')}</small>
            <span aria-live="polite">{uiLabel(flipped ? c.back : c.front, ctx.vars)}</span>
          </button>
          <div className="iu-cards-actions">
            <button type="button" className="icon-btn" aria-label={t('Vorherige Karte')} disabled={st.index === 0 || ctx.readOnly} onClick={() => save({ ...st, index: st.index - 1 })}>
              <ChevronLeft size={16} />
            </button>
            {flipped ? (
              <>
                <button type="button" className="btn small" disabled={ctx.readOnly} onClick={() => save(uiCardsMark(st, card, false, deck.length))}>
                  <X size={13} /> {t('Noch nicht')}
                </button>
                <button type="button" className="btn small primary" disabled={ctx.readOnly} onClick={() => save(uiCardsMark(st, card, true, deck.length))}>
                  <Check size={13} /> {t('Gewusst')}
                </button>
              </>
            ) : (
              <button type="button" className="btn small" onClick={() => setFlipped(true)}>
                {t('Umdrehen')}
              </button>
            )}
            <button type="button" className="icon-btn" aria-label={t('Nächste Karte')} disabled={ctx.readOnly} onClick={() => save({ ...st, index: st.index + 1 })}>
              <ChevronRight size={16} />
            </button>
          </div>
        </>
      ) : (
        <div className="iu-cards-done" role="status">
          <b>{t('{n} von {total} gewusst', { n: st.known.length, total: st.total })}</b>
          <div className="iu-cards-actions">
            {st.unknown.length > 0 && (
              <button type="button" className="btn small primary" disabled={ctx.readOnly} onClick={() => save(uiCardsRestart(st, true))}>
                {t('Nur offene üben')}
              </button>
            )}
            <button type="button" className="btn small" disabled={ctx.readOnly} onClick={() => save(uiCardsRestart(st, false))}>
              <RotateCcw size={13} /> {t('Alle von vorn')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- timer ---------------- */

/** A short tone (only after the user pressed start: no autoplay). */
function beep(audio: AudioContext | null) {
  if (!audio) return;
  try {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.6);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.6);
  } catch {
    // No sound then.
  }
}

export function UiTimer({ node, ctx }: { node: Leaf<'timer'>; ctx: LearnCtx }) {
  const key = node.var!;
  const mode = node.mode ?? 'countdown';
  const seconds = node.seconds ?? (mode === 'pomodoro' ? 1500 : 300);
  const pause = node.pause ?? 300;
  const st = uiTimerState(ctx.vars[key]);
  const [now, setNow] = useState(() => Date.now());
  const [said, setSaid] = useState('');
  const audio = useRef<AudioContext | null>(null);
  const latest = useRef({ st, ctx });
  latest.current = { st, ctx };
  useEffect(() => {
    if (!st.running) return;
    const step = () => {
      const at = Date.now();
      setNow(at);
      const r = uiTimerTick(mode, latest.current.st, at, seconds, pause);
      if (r.ended) {
        latest.current.ctx.set({ [key]: { ...r.state } as unknown as UiValue });
        setSaid(mode === 'countdown' ? t('Die Zeit ist um.') : r.state.phase === 'break' ? t('Pause!') : t('Weiter geht’s.'));
        if (node.sound) beep(audio.current);
      }
    };
    step();
    const timer = setInterval(step, 250);
    return () => clearInterval(timer);
  }, [st.running, st.startedAt, mode, seconds, pause, key, node.sound]);
  const len = uiTimerLength(mode, st, seconds, pause);
  const el = Math.min(uiTimerElapsed(st, now), len ?? Infinity);
  const shown = len === null ? el : len - el;
  const save = (next: typeof st) => ctx.set({ [key]: { ...next } as unknown as UiValue });
  const label = uiLabel(node.label, ctx.vars);
  return (
    <div className="iu-timer" role="group" aria-label={label || t('Timer')}>
      {label && <div className="iu-label">{label}</div>}
      <div className="iu-timer-row">
        <div className={`iu-timer-clock ${st.done ? 'is-done' : ''}`} aria-hidden="true">
          {uiClock(len === null ? shown : Math.ceil(shown - 1e-6))}
        </div>
        <div className="iu-timer-btns">
          {st.running ? (
            <button type="button" className="btn small" disabled={ctx.readOnly} onClick={() => save(uiTimerPause(st, Date.now()))}>
              <Pause size={13} /> {t('Pause')}
            </button>
          ) : (
            <button
              type="button"
              className="btn small primary"
              disabled={ctx.readOnly}
              onClick={() => {
                if (node.sound && !audio.current && typeof AudioContext !== 'undefined') audio.current = new AudioContext();
                setSaid('');
                save(uiTimerStart(st, Date.now()));
              }}
            >
              <Play size={13} /> {st.elapsed > 0 && !st.done ? t('Weiter') : t('Start')}
            </button>
          )}
          <button type="button" className="btn small" disabled={ctx.readOnly} onClick={() => save(uiTimerReset())}>
            <RotateCcw size={13} /> {t('Zurücksetzen')}
          </button>
        </div>
      </div>
      {len !== null && (
        <div className="iu-progress-bar" aria-hidden="true">
          <div style={{ width: `${(el / len) * 100}%` }} />
        </div>
      )}
      <div className="iu-timer-meta faint">
        {mode === 'pomodoro' && (
          <span>
            {st.phase === 'break' ? t('Pause') : t('Arbeitsphase')} · {t('{n} Runden', { n: st.rounds })}
          </span>
        )}
        {mode === 'countdown' && st.done && <span>{t('Die Zeit ist um.')}</span>}
        <span className="sr-only">{t('Zeit: {time}', { time: uiClock(shown) })}</span>
      </div>
      <div className="sr-only" role="status" aria-live="assertive">
        {said}
      </div>
    </div>
  );
}

/* ---------------- carousel ---------------- */

export function UiCarousel({ node, vars, render }: { node: Extract<UiNode, { type: 'carousel' }>; vars: UiVars; render: (n: UiNode) => ReactNode }) {
  const [i, setI] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  /** Page a button or key scrolls to: the scroll events on the way there do not count (they set an earlier page). */
  const target = useRef<number | null>(null);
  const n = node.children.length;
  const go = (to: number) => {
    const next = Math.max(0, Math.min(n - 1, to));
    setI(next);
    target.current = next;
    const el = track.current;
    if (el) el.scrollTo({ left: next * el.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      go(i + (e.key === 'ArrowLeft' ? -1 : 1));
    }
  };
  const label = uiLabel(node.label, vars);
  return (
    <section className="iu-carousel" aria-roledescription={t('Karussell')} aria-label={label || undefined} onKeyDown={onKey}>
      <div
        className="iu-carousel-track"
        ref={track}
        onScroll={(e) => {
          const el = e.currentTarget;
          const at = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
          if (target.current !== null) {
            if (Math.abs(el.scrollLeft - target.current * el.clientWidth) < 2) target.current = null;
            return;
          }
          if (at !== i && at >= 0 && at < n) setI(at);
        }}
      >
        {node.children.map((c, k) => (
          <div key={k} className="iu-carousel-page iu-stack" role="group" aria-roledescription={t('Seite')} aria-label={t('{n} von {total}', { n: k + 1, total: n })} inert={k !== i} aria-hidden={k !== i}>
            {render(c)}
          </div>
        ))}
      </div>
      <div className="iu-carousel-nav">
        <button type="button" className="icon-btn" aria-label={t('Vorherige Seite')} disabled={i === 0} onClick={() => go(i - 1)}>
          <ChevronLeft size={16} />
        </button>
        <div className="iu-carousel-dots">
          {node.children.map((_, k) => (
            <button key={k} type="button" className={k === i ? 'is-on' : ''} aria-label={t('Seite {n}', { n: k + 1 })} aria-current={k === i ? 'true' : undefined} onClick={() => go(k)} />
          ))}
        </div>
        <button type="button" className="icon-btn" aria-label={t('Nächste Seite')} disabled={i === n - 1} onClick={() => go(i + 1)}>
          <ChevronRight size={16} />
        </button>
      </div>
    </section>
  );
}

/* ---------------- editable list ---------------- */

function Cell({ col, value, label, disabled, onChange }: { col: UiListColumn; value: UiValue; label: string; disabled: boolean; onChange: (v: UiValue) => void }) {
  const type = col.type ?? 'text';
  if (type === 'check') return <input type="checkbox" aria-label={label} checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
  if (type === 'rating') {
    const max = col.max ?? 5;
    const v = typeof value === 'number' ? value : 0;
    return (
      <div className="iu-rating is-small" role="radiogroup" aria-label={label}>
        {Array.from({ length: max }, (_, i) => (
          <button key={i} type="button" role="radio" aria-checked={v === i + 1} aria-label={String(i + 1)} className={i < v ? 'is-on' : ''} disabled={disabled} onClick={() => onChange(v === i + 1 ? 0 : i + 1)}>
            <Star size={14} />
          </button>
        ))}
      </div>
    );
  }
  if (type === 'number')
    return <input className="input" type="number" inputMode="decimal" step="any" aria-label={label} value={typeof value === 'number' && Number.isFinite(value) ? value : ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  return <input className="input" aria-label={label} value={uiText(value ?? '')} maxLength={1000} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}

export function UiList({ node, ctx }: { node: Leaf<'list'>; ctx: LearnCtx }) {
  const cols = node.columns;
  const items = uiListItems(ctx.vars[node.var], cols);
  const [draft, setDraft] = useState('');
  const label = uiLabel(node.label, ctx.vars);
  const max = node.max ?? 200;
  const save = (next: typeof items) => ctx.set({ [node.var]: next as UiValue });
  const add = () => {
    if (items.length >= max) return;
    save(uiListAdd(items, uiListBlank(cols, draft.trim()), max));
    setDraft('');
  };
  const name = (it: (typeof items)[number], i: number) => (typeof it === 'string' ? it : uiText(it[cols?.[0].key ?? ''] ?? '')) || t('Eintrag {n}', { n: i + 1 });
  const rowActions = (i: number, it: (typeof items)[number]) => (
    <div className="iu-list-act">
      <button type="button" className="icon-btn small" aria-label={t('{name} nach oben', { name: name(it, i) })} disabled={ctx.readOnly || i === 0} onClick={() => save(uiListMove(items, i, -1))}>
        <ArrowUp size={13} />
      </button>
      <button type="button" className="icon-btn small" aria-label={t('{name} nach unten', { name: name(it, i) })} disabled={ctx.readOnly || i === items.length - 1} onClick={() => save(uiListMove(items, i, 1))}>
        <ArrowDown size={13} />
      </button>
      <button type="button" className="icon-btn small" aria-label={t('{name} entfernen', { name: name(it, i) })} disabled={ctx.readOnly} onClick={() => save(uiListRemove(items, i))}>
        <Trash2 size={13} />
      </button>
    </div>
  );
  return (
    <div className="iu-list" role="group" aria-label={label || t('Liste')}>
      {label && <div className="iu-label">{label}</div>}
      {!cols?.length ? (
        <ul className="iu-list-plain">
          {items.map((it, i) => (
            <li key={i}>
              <input className="input" aria-label={t('Eintrag {n}', { n: i + 1 })} value={String(it)} maxLength={1000} disabled={ctx.readOnly} onChange={(e) => save(uiListSet(items, i, null, e.target.value))} />
              {rowActions(i, it)}
            </li>
          ))}
        </ul>
      ) : (
        <div className="iu-table-wrap">
          <table className="iu-table iu-list-table">
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c.key} className={c.type === 'number' ? 'is-num' : c.type === 'check' ? 'is-check' : undefined}>
                    {c.label ?? c.key}
                  </th>
                ))}
                <th>
                  <span className="sr-only">{t('Aktionen')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, i) => (
                <tr key={i}>
                  {cols.map((c) => (
                    <td key={c.key} className={`is-${c.type ?? 'text'}`}>
                      <Cell col={c} value={typeof it === 'string' ? (c === cols[0] ? it : null) : (it[c.key] ?? null)} label={`${c.label ?? c.key} ${i + 1}`} disabled={ctx.readOnly} onChange={(v) => save(uiListSet(items, i, c.key, v, c.type))} />
                    </td>
                  ))}
                  <td>{rowActions(i, it)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items.length === 0 && <div className="iu-empty">{t('Noch keine Einträge')}</div>}
      <form
        className="iu-list-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="input" aria-label={t('Neuer Eintrag')} placeholder={node.placeholder ? uiLabel(node.placeholder, ctx.vars) : t('Neuer Eintrag …')} value={draft} maxLength={1000} disabled={ctx.readOnly || items.length >= max} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className="btn small" disabled={ctx.readOnly || items.length >= max}>
          <Plus size={13} /> {t('Hinzufügen')}
        </button>
      </form>
    </div>
  );
}

/** Readable line of a learning component for the chip of a sent view. */
export function learnSummary(n: UiLeaf, vars: UiVars): string | null {
  switch (n.type) {
    case 'quiz': {
      const st = uiQuizState(vars[n.var!], n.questions.length);
      return st.checked ? t('Quiz: {n} von {total} richtig', { n: st.score, total: st.total }) : t('Quiz: {n} von {total} beantwortet', { n: st.answers.filter((a) => a.length).length, total: st.total });
    }
    case 'flashcard': {
      const st = uiCardsState(vars[n.var!], n.cards.length);
      return t('Karten: {n} von {total} gewusst', { n: st.known.length, total: st.total });
    }
    case 'timer': {
      const st = uiTimerState(vars[n.var!]);
      return `${uiLabel(n.label, vars) || t('Timer')}: ${uiClock(uiTimerElapsed(st, Date.now()))}`;
    }
    case 'list': {
      const label = uiLabel(n.label, vars);
      return `${label ? `${label}: ` : ''}${t('{n} Einträge', { n: uiListItems(vars[n.var], n.columns).length })}`;
    }
    default:
      return null;
  }
}
