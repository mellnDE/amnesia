import { useContext, useEffect, useId, useRef, useState } from 'react';
import { contextFill, locale, t, tn, type AiContextFill, type AiContextQuery, type AiContextUsage, type AiNoteContextInput, type AiNoteRef } from '@vault/shared';
import { api } from '../../lib/connection';
import { ContextTrimmed } from './Message';
import { RING_LENGTH, RING_MIN_SHARE, ringLabel, ringNotice, ringOffset, ringShare, tokenNumber } from './feedback-compare';
import { currentModel, useAi, visibleMessages } from './store';
import { WorkspaceContext } from '../../workspace/store';

/** Wait after a change before asking the server again (typing does not ask: the client adds the text itself). */
const REFRESH_MS = 250;
const NO_NOTES: AiNoteRef[] = [];

/**
 * The settings of a chat not created yet (none once it exists): chosen before the first message, and the folder page
 * it starts in – not in the vault's `panel`, whose chats never have a folder (`ask` with `stay`).
 */
export function draftQuery(hasChat: boolean, settings: { systemPrompt: string; params: { contextLength: number | null; maxTokens: number | null } }, draftFolder: string | null, panel: boolean): AiContextQuery['draft'] {
  if (hasChat) return undefined;
  const folder = panel ? null : draftFolder;
  return { ...(settings.systemPrompt ? { systemPrompt: settings.systemPrompt } : {}), contextLength: settings.params.contextLength, maxTokens: settings.params.maxTokens, ...(folder ? { folderId: folder } : {}) };
}

/**
 * What the server says about the next request (2.19, K7): asked again when the chat, the place in it, the model, the
 * attachments, the note or the chat's settings change, and after an answer. Null: no known window (ring hidden);
 * undefined: not asked yet (the ring's place is kept, Gegenprüfung B BV-05).
 */
function useContextUsage(attachments: string[], note: AiNoteContextInput | undefined, notes: AiNoteRef[], busy: boolean): AiContextUsage | null | undefined {
  const chat = useAi((s) => s.chat);
  const modelId = useAi(() => currentModel());
  const configKnown = useAi((s) => s.config !== null || s.configError !== null);
  // A chat not created yet: the settings chosen for it and the folder page it will start in.
  const draftSettings = useAi((s) => s.draftSettings);
  const panel = !!useContext(WorkspaceContext);
  const draftFolder = useAi((s) => s.draftFolder);
  const [usage, setUsage] = useState<AiContextUsage | null | undefined>(undefined);
  const leaf = visibleMessages(chat).at(-1)?.id ?? null;
  const draft = draftQuery(!!chat, draftSettings, draftFolder, panel);
  const key = JSON.stringify([chat?.id ?? null, leaf, modelId, attachments, note?.vaultId, note?.path, note?.note, notes, draft, busy, chat?.params, chat?.systemPrompt, chat?.folderId, chat?.messages.length]);
  const run = useRef(0);
  useEffect(() => {
    const n = ++run.current;
    // An answer is being written: the history still grows, the numbers come once it is done.
    if (busy || !modelId) return;
    const timer = setTimeout(() => {
      api
        .aiContextUsage({ chatId: chat?.id ?? null, parentId: leaf, modelId, attachments, ...(note ? { context: note } : {}), ...(notes.length ? { notes } : {}), ...(draft ? { draft } : {}) })
        .then((u) => n === run.current && setUsage(u))
        .catch(() => n === run.current && setUsage(null));
    }, REFRESH_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // No model yet because the config is still loading: unknown as well.
  return modelId ? usage : configKnown ? null : undefined;
}

/** The parts in the bar and the legend of the tooltip (only those that take room, the system prompt always). */
function parts(f: AiContextFill) {
  return [
    { key: 'system', label: t('System-Prompt'), tokens: f.parts.system, show: true },
    { key: 'attached', label: t('Anhänge und Notizen'), tokens: f.parts.attached, show: f.parts.attached > 0 },
    { key: 'history', label: tn(f.messages, 'Verlauf (1 Nachricht)', 'Verlauf ({n} Nachrichten)'), tokens: f.parts.history, show: f.messages > 0 },
    { key: 'input', label: t('Eingabe'), tokens: f.parts.input, show: f.parts.input > 0 },
    // Measured with the last answer (2.21): tool descriptions, the provider's own prompt, knowledge.
    { key: 'tools', label: t('Werkzeuge, Wissen und Anbieter-Prompt (gemessen)'), tokens: f.parts.tools ?? 0, show: (f.parts.tools ?? 0) > 0 },
  ].filter((p) => p.show);
}

/**
 * The ring next to the send button: how full the context window of the chosen model will be with this question
 * (conversation, system prompt, attachments, the open note, the typed text). Grey-violet, from 80 % yellow, from 95 %
 * (or once older messages drop out) red. Hover, focus or a tap shows the numbers; when older messages no longer fit
 * it says so with "Neuen Chat beginnen" (the same notice as under the answer, Q-82). No known window: no ring.
 */
export function ContextRing({ text, attachments, note, notes = NO_NOTES, busy }: { text: string; attachments: string[]; note?: AiNoteContextInput; notes?: AiNoteRef[]; busy: boolean }) {
  const usage = useContextUsage(attachments, note, notes, busy);
  const fill = usage ? contextFill(usage, text.length) : null;
  // Until the first answer the ring's place stays free: the buttons beside it (dictation, live) did jump 40 px.
  if (usage === undefined) return <span className="ai-ctx-ring is-pending" aria-hidden="true" />;
  return fill ? <RingView fill={fill} /> : null;
}

/** The ring itself and its tooltip (`open`: shown from the start, for tests). */
export function RingView({ fill, open: initial = false }: { fill: AiContextFill; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  const [pinned, setPinned] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const id = useId();
  // A tap outside closes a ring opened by a tap (touch has no hover).
  useEffect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setPinned(false);
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [pinned]);
  const loc = locale();
  const { tokens, percent } = ringLabel(fill, loc);
  const dropped = fill.trimmed > 0 ? tn(fill.trimmed, '1 ältere Nachricht geht nicht mehr mit.', '{n} ältere Nachrichten gehen nicht mehr mit.') : '';
  // Older messages drop out: the window is full – the whole conversation no longer fits, whatever share the rest takes (B-7).
  const needed = t('Verlauf und Antwort bräuchten ~{needed} von {limit} Tokens', { needed: tokenNumber(fill.needed, loc), limit: tokenNumber(fill.limit, loc) });
  // Screen readers hear the state without opening it (older messages drop out).
  const label = fill.trimmed > 0 ? [t('Kontext voll'), needed, dropped].join(' – ') : t('Kontext: {tokens} ({percent} %)', { tokens, percent });
  const drawn = ringShare(fill);
  const shown = open || pinned;
  // With "Neuen Chat beginnen" in it the popup is a small dialog, else a plain tooltip.
  const dialog = fill.trimmed > 0;
  const total = Math.max(1, fill.limit);
  return (
    <span
      ref={box}
      className={`ai-ctx-ring is-${fill.level}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node)) {
          setOpen(false);
          setPinned(false);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && shown) {
          e.stopPropagation();
          setOpen(false);
          setPinned(false);
        }
      }}
    >
      <button type="button" className="ai-ctx-ring-btn" aria-label={label} aria-expanded={shown} aria-haspopup={dialog ? 'dialog' : undefined} {...(shown ? (dialog ? { 'aria-controls': id } : { 'aria-describedby': id }) : {})} onClick={() => setPinned((p) => !p)}>
        <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <circle className="track" cx="11" cy="11" r="8.5" fill="none" strokeWidth="2.6" />
          {drawn >= RING_MIN_SHARE && <circle className="fill" cx="11" cy="11" r="8.5" fill="none" strokeWidth="2.6" strokeDasharray={RING_LENGTH} strokeDashoffset={ringOffset(drawn)} strokeLinecap="round" />}
        </svg>
      </button>
      {shown && (
        <div className="ai-ctx-tip" id={id} {...(dialog ? { role: 'dialog', 'aria-label': t('Kontextfenster') } : { role: 'tooltip' })}>
          {fill.trimmed > 0 ? (
            <>
              <div>
                <b>{t('Kontext voll')}</b> · {needed}
              </div>
              <div>{t('Es gehen mit: {tokens}', { tokens })}</div>
            </>
          ) : (
            <div>
              <b>{t('Kontext {percent} %', { percent })}</b> · {tokens}
            </div>
          )}
          <div className="ai-ctx-bar" aria-hidden="true">
            {parts(fill).map((p) => (
              <span key={p.key} className={`is-${p.key}`} style={{ width: `${Math.min(100, (p.tokens / total) * 100)}%` }} />
            ))}
          </div>
          <div className="ai-ctx-legend">
            {parts(fill).map((p) => (
              <span key={p.key} className="ai-ctx-row">
                <span className={`ai-ctx-dot is-${p.key}`} aria-hidden="true" />
                <span>{p.label}</span>
                <span className="ai-ctx-num">{tokenNumber(p.tokens, loc)}</span>
              </span>
            ))}
          </div>
          {fill.trimmed > 0 ? (
            <div className="ai-ctx-warn">
              <span>{dropped}</span>
              <ContextTrimmed />
            </div>
          ) : (
            ringNotice(fill) && <div className="ai-ctx-warn">{ringNotice(fill)}</div>
          )}
          {/* Since 2.24 (K1-01) the server cuts to the shown window also without a set length; `notCut` only from older servers. */}
          {fill.notCut ? (
            <div className="ai-ctx-note">{fill.estimated ? t('Geschätztes Fenster: In den Einstellungen ist keine Kontextlänge gesetzt, der Verlauf wird nicht gekürzt.') : t('Vom Modell gemeldetes Fenster; der Verlauf wird nicht gekürzt.')}</div>
          ) : (
            fill.estimated && <div className="ai-ctx-note">{t('Geschätztes Fenster: In den Einstellungen ist keine Kontextlänge gesetzt; ältere Nachrichten gehen ab hier nicht mehr mit.')}</div>
          )}
          <div className="ai-ctx-note">{t('Geschätzt mit etwa 4 Zeichen je Token. Nicht mitgezählt: Werkzeughinweise, Skills und automatisches Vault- bzw. Ordner-Wissen.')}</div>
        </div>
      )}
    </span>
  );
}
