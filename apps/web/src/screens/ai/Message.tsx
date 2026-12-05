import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Quote, Brain, Image as ImageIcon, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, FilePlus2, FileText, Globe, Info, Pencil, RefreshCw, NotebookPen, Replace, ShieldCheck, Sparkles, Square, SquarePen, SquareTerminal, TextCursorInput, ArrowDownToLine, Wrench, Library, AppWindow, SlidersHorizontal, CornerDownRight, ListOrdered, Target, Eye, FolderOpen, GitFork, MoreHorizontal, GraduationCap } from 'lucide-react';
import { HelperIcon, helperTone } from './HelperIcon';
import { HelperHover } from './HelperCard';
import { helperMentions, useAiHelpers } from './helpers';
import { answerBlocks, arenaPair, foldAnswerBlocks, locale, siblings, t, tn, tx, visibleAnswerText, type AiAnswerBlock, type AiAttachment, type AiChatDTO, type AiCourseAreasCard, type AiMessageDTO, type AiPendingApproval, type AiSource, type AiThoughtItem, type AiToolCode, type AiToolDecision, type AiToolStep } from '@vault/shared';
import { api } from '../../lib/connection';
import { QuoteButton } from './QuoteButton';
import { useSettings } from '../../lib/settings';
import { navigate } from '../../lib/router';
import { toast, toastError, useApp } from '../../lib/store';
import { download, openExternal } from '../../lib/util';
import { clockTime, dayBreaks, fullDateTime, toInstant } from '../../lib/date-format';
import { copyText } from '../../workspace/EditorMenu';
import { WorkspaceContext } from '../../workspace/store';
import { insertAnswerIntoNote, noteHasSelection, openNoteProblem, type AnswerInsertMode } from '../../workspace/ai-panel';
import { NoteSources, QuestionNotes } from './NoteSources';
import { saveAnswerAsNote } from './dialogs';
import { EFFORT_NAMES } from './effort';
import { openMenu, prompt, useMenuOpen } from '../../components/ui';
import { AiMarkdown } from './Markdown';
import { AnswerText } from './ui/UiBlocks';
import { McpAppCards } from './ui/McpAppView';
import { AskCard } from './ui/AskCard';
import { Reveal } from './Reveal';
import { nextStatusWord } from './status-words';
import { StatusGalaxy } from './StatusGalaxy';
import { drawTool, isDarkColorScheme, isThemeMotionStill, mountFigureCanvas, rootVar, useAiAnim, type AiAnim, type StatusFigureMode } from './theme-figures';
import { useAttachmentUrl } from './images/urls';
import { AnswerImages, ImageAnswerBar, ImageForming } from './images/ImageGrid';
import { UiChatFiles } from './ui/UiLearn';
import { ChatFilesDialog } from './FilesDialog';
import { askSuggestion, decideTool, editAnswer, editQuestion, forgetMemory, forkChat, openChat, regenerate, rememberText, stopAnswers, switchVariant, useAi, type StreamInfo } from './store';
import { answerActions, answerOut, canForkAt, chatAccess, continueLabel, fallbackStream as streamWithout, interruptedActions, isChatBusy, quotedList, tokensPerSecond, toolSourceName } from './chat-ui';
import { EDIT_MESSAGE_EVENT } from './ai-keys';
import { interruptedByCorrection, userMark } from './queue-goal';
import { GoalDone } from './GoalBar';
import { FeedbackButtons, FeedbackWhy } from './Feedback';
import { ArenaPair, compareEntry } from './Arena';
import { compareAnswer } from './feedback-compare';
// Reading aloud with the live mode's voice or the browser's (2.19, K8).
import { ReadAloud } from './read-aloud';
import { ScheduleApprovalBody } from './schedules/ScheduleApprovalBody';
import { AnswerFiles, AttachmentChip } from './preview/FileChip';
import { loadMemoryCategories, memoryPlaceLabel, useMemoryCategories } from './memory-categories';
import { ForkMark } from './ForkBar';

const quoted = quotedList;

/** What the server does before the answer (web search) instead of a random word. */
function phaseLabel(stream: StreamInfo): string | null {
  if (stream.phase === 'query') return t('Überlegt, wonach es sucht');
  if (stream.phase === 'search') return stream.queries?.length ? t('Sucht im Web nach {q}', { q: quoted(stream.queries) }) : t('Sucht im Web');
  if (stream.phase === 'fetch') return t('Liest {n} Seiten', { n: stream.pages ?? 1 });
  if (stream.phase === 'tool' && stream.tool === 'vault_search') return t('Durchsucht deine Notizen');
  if (stream.phase === 'tool' && stream.tool === 'vault_read') return t('Liest eine Notiz');
  if (stream.phase === 'tool' && stream.tool === 'vault_list') return t('Sieht sich einen Vault an');
  if (stream.phase === 'tool') return t('Nutzt {tool}', { tool: stream.tool ?? t('ein Werkzeug') });
  if (stream.phase === 'run') return stream.tool === 'run_code' ? t('Führt Code aus') : t('Führt {tool} aus', { tool: stream.tool ?? t('ein Skript') });
  if (stream.phase === 'approval') return stream.tool === 'ask_user' ? t('Wartet auf deine Antwort') : t('Wartet auf deine Freigabe');
  if (stream.phase === 'image') return stream.tool === 'enhance' ? t('Formuliert den Prompt aus') : stream.progress !== undefined ? t('Malt das Bild ({n} %)', { n: Math.round(stream.progress * 100) }) : t('Malt das Bild');
  return null;
}

/** Which figure the status galaxy shows: thinking, searching, reading, approval, image, or waiting (Space maps approval/image to wait/tool unchanged). */
function statusMode(stream: StreamInfo, thinking: boolean, anim: AiAnim = 'space'): StatusFigureMode {
  if (stream.phase === 'search') return 'search';
  if (stream.phase === 'fetch') return 'read';
  if (stream.phase === 'image') return anim === 'space' ? 'tool' : 'image';
  if (stream.phase === 'tool') return 'tool';
  if (stream.phase === 'run') return 'run';
  if (stream.phase === 'approval') return anim === 'space' ? 'wait' : 'approval';
  if (thinking || stream.phase === 'query') return 'think';
  return 'wait';
}

/** Rotating status word of the Claude Code style; words change every few seconds, the seconds count along. */
function useStatusTicker() {
  const [word, setWord] = useState(() => nextStatusWord(null));
  const [, tick] = useState(0);
  useEffect(() => {
    const words = setInterval(() => setWord((w) => nextStatusWord(w)), 2600);
    const clock = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      clearInterval(words);
      clearInterval(clock);
    };
  }, []);
  return word;
}

/**
 * One line while the model works – thinking or waiting for the answer. Claude Code style: a small galaxy whose figure
 * shows the phase (StatusGalaxy), then "Grübelt … (4 s ·
 * ↓ 120 Tokens)"; plain style: a shimmering "Denke nach …" (like ChatGPT). Both shimmer; with thoughts there is
 * an arrow that unfolds them, running along live.
 */
export function ThinkingIndicator({
  stream,
  claudeStyle,
  thoughts,
  open,
  onToggle,
  thinking = false,
  canStop = true,
  scope = 'main',
}: {
  stream: StreamInfo;
  claudeStyle: boolean;
  thoughts: string;
  open: boolean;
  onToggle: () => void;
  thinking?: boolean;
  /** False for someone reading a shared chat (R3-U): only the owner can stop, so no "Esc zum Stoppen". */
  canStop?: boolean;
  scope?: string;
}) {
  const anim = useAiAnim();
  const word = useStatusTicker();
  const box = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const text = thoughts.trim();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  const secs = Math.max(0, Math.round((Date.now() - stream.startedAt) / 1000));
  const tokens = Math.round(stream.chars / 4);
  const label = phaseLabel(stream);
  const head = claudeStyle ? (
    <>
      <span className="ai-status-spinner" aria-hidden="true">
        <StatusGalaxy mode={statusMode(stream, !!thinking, anim)} scope={scope} />
      </span>
      <span key={label ?? word} className="ai-status-word ai-shimmer-text">
        {label ?? word} …
      </span>
      <span className="ai-status-meta">
        ({secs} s{tokens > 0 ? ` · ↓ ${tokens} ${t('Tokens')}` : ''}{canStop && <span className="ai-status-esc"> · {t('Esc zum Stoppen')}</span>})
      </span>
    </>
  ) : (
    <>
      <span className={`ai-status-icon ${stream.phase === 'tool' || stream.phase === 'run' ? 'is-tool' : stream.phase === 'approval' ? 'is-wait' : ''}`} data-phase={stream.phase ?? 'think'} aria-hidden="true">
        {stream.phase === 'run' ? <SquareTerminal size={14} /> : stream.phase === 'image' ? <ImageIcon size={14} /> : stream.phase === 'tool' || stream.phase === 'approval' ? <Wrench size={14} /> : label ? <Globe size={14} /> : <Brain size={14} />}
      </span>
      <span key={label ?? 'think'} className="ai-status-word ai-shimmer-text">
        {label ?? t('Denke nach')} …
      </span>
    </>
  );
  return (
    <div className={`ai-thinking ${claudeStyle ? 'is-claude' : 'is-plain'} ${label ? 'is-phase' : ''} ${open ? 'is-open' : ''}`} role="status" aria-live="polite">
      {text ? (
        <button type="button" className="ai-status ai-think-toggle" aria-expanded={open} title={open ? t('Denkprozess ausblenden') : t('Denkprozess zeigen')} onClick={onToggle}>
          {head}
          <ChevronDown size={14} className="ai-think-chevron" aria-hidden="true" />
        </button>
      ) : (
        <div className="ai-status">{head}</div>
      )}
      {text && open && (
        <div ref={box} className={`ai-thinking-live ${overflow ? 'is-overflowing' : ''}`} aria-label={t('Gedanken')} aria-live="off">
          {text}
        </div>
      )}
    </div>
  );
}

/**
 * The steps of a round – thoughts, searches and tool calls – as a timeline: a line with a dot per step (running:
 * pulsing, done: green, failed or turned down: red / grey). A tool step unfolds its arguments and result.
 */
export function Timeline({ items, live = false }: { items: AiThoughtItem[]; live?: boolean }) {
  return (
    <ol className={`ai-timeline ${live ? 'is-live' : ''}`}>
      {items.map((item, i) =>
        item.kind === 'tool' ? (
          <ToolStepRow key={item.step.id} step={item.step} />
        ) : item.kind === 'note' ? (
          <li key={`note-${i}`} className="ai-tl-step is-note">
            <AiMarkdown text={item.text} />
          </li>
        ) : item.kind === 'search' ? (
          <li key={`search-${i}`} className="ai-tl-step is-search">
            <Globe size={13} /> {t('Gesucht nach {q}', { q: quoted(item.queries) })}
          </li>
        ) : (
          <li key={`thought-${i}`} className="ai-tl-step is-thought">
            <AiMarkdown text={item.text} />
          </li>
        ),
      )}
    </ol>
  );
}

/** Names of the built-in note tools in the steps (2.16.0: before only those with code or a card had one). */
const VAULT_TOOL_TITLES: Record<string, string> = {
  vault_search: 'Notizen durchsuchen',
  vault_read: 'Notiz lesen',
  vault_list: 'Notizen auflisten',
  vault_create: 'Vault anlegen',
  note_write: 'Notiz schreiben',
  note_move: 'Verschieben',
  note_copy: 'Kopieren',
  note_delete: 'Löschen',
  vault_rename: 'Vault umbenennen',
};
const stepTitle = (step: AiToolStep) =>
  step.code
    ? codeTitle(step.code)
    : step.source === 'agy'
      ? /image/i.test(step.tool)
        ? t('Bild erzeugen')
        : t('Gemini-Werkzeug {name}', { name: step.tool })
      : step.source === 'vault' && VAULT_TOOL_TITLES[step.tool] ? t(VAULT_TOOL_TITLES[step.tool]) : step.source === 'code' && step.tool === 'show_files' ? t('Dateien zeigen') : step.tool;
/** Characters of text after a round of steps from which it counts as the answer (a line before a call is shorter). */
const ANSWER_STARTED = 120;

/** Seconds with one decimal in the language of the interface (0,4 s in German). */
export const secondsText = (ms: number) => `${ms < 50 ? '< ' : ''}${(Math.max(ms, 50) < 100 ? 0.1 : ms / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
const codeTitle = (code: AiToolCode) => (code.language === 'bash' ? t('Bash ausführen') : code.language === 'markdown' ? t('Notiz schreiben') : t('Python ausführen'));

/** Code of a tool call as a fenced block (highlighted and copyable like code in answers). */
/** Code longer than the card shows (2.23.0: up to 1 million characters run, 20 000 are shown). */
function CodeCut({ code }: { code: AiToolCode }) {
  if (!code.length || code.length <= code.text.length) return null;
  const n = (x: number) => x.toLocaleString(locale());
  return <div className="ai-code-cut faint">{t('Gekürzt dargestellt ({shown} von {total} Zeichen)', { shown: n(code.text.length), total: n(code.length) })}</div>;
}

function codeFence(code: AiToolCode): string {
  const fence = code.text.includes('```') ? '~~~~' : '```';
  return `${fence}${code.language}\n${code.text.replace(/\n$/, '')}\n${fence}`;
}

/** Short state of a tool step for its line. */
function stepState(step: AiToolStep): string {
  if (step.state === 'running') return t('läuft …');
  if (step.state === 'error') return t('Fehler');
  if (step.state === 'denied') return t('nicht ausgeführt');
  return '';
}

/** Seconds since a running tool call showed up (counts along). */
function Elapsed() {
  const [since] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(i);
  }, []);
  return <span className="ai-tl-ms">{Math.floor((Date.now() - since) / 1000)} s</span>;
}

/**
 * 2.32 (F): a helper's call – open while it runs (preview choice B), folded afterwards; the user's click decides then.
 * Inside: its task, its own tool steps and its answer.
 */
function HelperStepRow({ step, helper }: { step: AiToolStep; helper: NonNullable<AiToolStep['helper']> }) {
  const running = step.state === 'running';
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? running;
  const n = (x: number) => x.toLocaleString(locale());
  const tokens = helper.tokensIn != null || helper.tokensOut != null ? t('{in} → {out} Tokens', { in: n(helper.tokensIn ?? 0), out: n(helper.tokensOut ?? 0) }) : '';
  const detail = running ? t('läuft …') : step.state === 'done' ? tokens : (step.summary ?? stepState(step));
  return (
    <li className={`ai-tl-step is-tool is-helper ${helperTone(helper.color)} is-${step.state}`}>
      <button type="button" className="ai-tl-tool" aria-expanded={open} onClick={() => setToggled(!open)}>
        <HelperHover name={helper.name} snapshot={helper} focusable={false}>
          <HelperIcon icon={helper.icon} size={13} />
          <span className="ai-tl-name">{t('Helfer {name}', { name: helper.name })}</span>
        </HelperHover>
        {helper.model && <span className="ai-tl-source">· {helper.model}</span>}
        {detail && <span className="ai-tl-summary">· {detail}</span>}
        {step.ms != null ? <span className="ai-tl-ms">{secondsText(step.ms)}</span> : running && <Elapsed />}
      </button>
      {open && (
        <div className="ai-helper-body">
          <div className="ai-helper-task">
            <span className="ai-tl-label">{t('Auftrag')}</span>
            <div>{helper.task}</div>
          </div>
          {helper.steps.length > 0 && (
            <ol className="ai-timeline ai-helper-steps">
              {helper.steps.map((s) => (
                <ToolStepRow key={s.id} step={s} />
              ))}
            </ol>
          )}
          {helper.text && (
            <div className="ai-helper-answer">
              <span className="ai-tl-label">{t('Antwort des Helfers')}</span>
              <AiMarkdown text={helper.text} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** The helper a call of an approval card belongs to: its icon and tone from the profiles (the card has its name). */
function ApprovalHelper({ name }: { name: string }) {
  const h = useAiHelpers((st) => st.helpers.find((x) => x.name.toLocaleLowerCase() === name.toLocaleLowerCase()));
  return (
    <span className={`ai-approval-helper ${helperTone(h?.color)}`}>
      <HelperIcon icon={h?.icon} size={12} /> {t('Helfer {name}', { name })}
    </span>
  );
}

function ToolStepRow({ step }: { step: AiToolStep }) {
  if (step.helper) return <HelperStepRow step={step} helper={step.helper} />;
  return <PlainToolStepRow step={step} />;
}

const TOOL_ICON_SIZE = 18;

/** Running-step pulse (18×18 canvas) for Natur and Classic; Space keeps its Lucide icon and pulsing dot. */
function ToolStepIcon({ style }: { style: Exclude<AiAnim, 'space'> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    return mountFigureCanvas(
      ref.current,
      TOOL_ICON_SIZE,
      () => !isThemeMotionStill(style),
      (ctx, t) => {
        // Cached per theme change by the shared observer (R5-R18).
        drawTool(ctx, style, rootVar('--accent', '#888'), t, rootVar('--border', '#888'), TOOL_ICON_SIZE, isDarkColorScheme());
      },
    );
  }, [style]);
  return <canvas ref={ref} className="ai-tl-anim" aria-hidden="true" style={{ width: TOOL_ICON_SIZE, height: TOOL_ICON_SIZE }} />;
}

function PlainToolStepRow({ step }: { step: AiToolStep }) {
  const anim = useAiAnim();
  const [open, setOpen] = useState(false);
  const state = stepState(step);
  const detail = step.state === 'running' ? state : [step.summary, step.state === 'done' ? '' : state].filter(Boolean)[0] ?? '';
  return (
    <li className={`ai-tl-step is-tool is-${step.state}`}>
      <button type="button" className="ai-tl-tool" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={anim !== 'space' ? 'ai-tl-icon-slot' : undefined} aria-hidden={anim !== 'space' ? true : undefined}>
          {step.state === 'running' && anim !== 'space' ? (
            <ToolStepIcon style={anim} />
          ) : step.run ? (
            <SquareTerminal size={13} />
          ) : step.source === 'code' && step.tool === 'show_files' ? (
            <Eye size={13} />
          ) : (
            <Wrench size={13} />
          )}
        </span>
        <span className="ai-tl-name">{stepTitle(step)}</span>
        <span className="ai-tl-source">· {toolSourceName(step)}</span>
        {detail && <span className="ai-tl-summary">· {detail}</span>}
        {step.ms != null ? <span className="ai-tl-ms">{secondsText(step.ms)}</span> : step.state === 'running' && <Elapsed />}
      </button>
      {step.notes?.length ? (
        <div className="ai-tl-notes">
          {step.notes.map((n) => (
            <button
              key={`${n.vaultId}:${n.path}`}
              type="button"
              className="ai-tl-note"
              title={t('{path} in „{vault}“ öffnen', { path: n.path, vault: n.vaultName })}
              onClick={() => navigate({ name: 'vault', vaultId: n.vaultId, path: n.path })}
            >
              <FileText size={12} />
              <span>{n.title}</span>
              <span className="faint">· {n.vaultName}</span>
            </button>
          ))}
        </div>
      ) : null}
      {open && (
        <div className={`ai-tl-detail ${step.code?.language === 'markdown' ? 'is-prose' : ''}`}>
          {step.code ? (
            <>
              <div className="ai-tl-label">{step.code.language === 'markdown' ? t('Inhalt') : t('Code')}</div>
              <AiMarkdown text={codeFence(step.code)} />
              <CodeCut code={step.code} />
            </>
          ) : (
            <>
              <div className="ai-tl-label">{t('Argumente')}</div>
              <pre>{step.args}</pre>
            </>
          )}
          {step.output && (
            <>
              <div className="ai-tl-label">{t('Ausgabe')}</div>
              <pre>{step.output}</pre>
            </>
          )}
          {step.summary && !step.output && (
            <>
              <div className="ai-tl-label">{t('Ergebnis')}</div>
              <pre>{step.summary}</pre>
            </>
          )}
          {step.files?.length ? <div className="ai-tl-label">{t('Dateien: {list}', { list: step.files.map((f) => f.name).join(', ') })}</div> : null}
        </div>
      )}
    </li>
  );
}

/** Titles of the approval card for the bulk tools (2.15.0). */
const CHANGE_TITLES = { move: 'Verschieben', copy: 'Kopieren', transfer: 'In anderen Vault verschieben', delete: 'Löschen', rename: 'Vault umbenennen' } as const;

/**
 * A tool call waits for the user: what it would do, with Erlauben / Immer erlauben / Ablehnen (in the answer, where
 * it happens; in the live mode with its own decision, beta.4).
 */
export function ApprovalCard({ message, pending, onDecide }: { message?: AiMessageDTO; pending: AiPendingApproval; onDecide?: (d: AiToolDecision) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const decide = async (d: AiToolDecision) => {
    setBusy(true);
    if (onDecide) await onDecide(d);
    else if (message) await decideTool(message, pending.id, d);
    setBusy(false);
  };
  // Variant 1B chosen by the user (2.14.0): "Erlauben" with a choice how far it holds.
  // S-181: reading in a shared folder with someone else's instructions – this chat or this once, never "always".
  const foreign = pending.foreignFolder;
  const more = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      foreign
        ? [{ label: t('Nur dieses Mal'), onClick: () => void decide('allow') }]
        : [
            { label: t('Nur dieses Mal'), onClick: () => void decide('allow') },
            { label: t('In diesem Chat immer'), onClick: () => void decide('chat') },
            { label: t('In allen Chats immer'), onClick: () => void decide('always') },
          ],
    );
  };
  const change = pending.change;
  const count = change ? change.items.length + (change.more ?? 0) : 0;
  const what = change
    ? change.kind === 'rename'
      ? t('Möchte den Vault „{vault}“ in „{name}“ umbenennen.', { vault: change.vault, name: change.name ?? '' })
      : change.kind === 'delete'
        ? t('Möchte {n} Einträge in „{vault}“ löschen (wiederherstellbar).', { n: count, vault: change.vault })
        : change.kind === 'move'
          ? t('Möchte {n} Einträge in „{vault}“ verschieben bzw. umbenennen.', { n: count, vault: change.vault })
          : t(change.kind === 'transfer' ? 'Möchte {n} Einträge aus „{vault}“ nach „{to}“ verschieben.' : 'Möchte {n} Einträge aus „{vault}“ nach „{to}“ kopieren.', { n: count, vault: change.vault, to: change.toVault ?? '' })
    : pending.areas
      ? t('Möchte die Bereiche der Kurskarte umbauen:')
    : pending.course
      ? t('Möchte den Kurs „{name}“ als neuen Vault anlegen: {chapters} Kapitel, {lessons} Lektionen, {quizzes} mit Quiz.', { name: pending.course.name, chapters: pending.course.chapters.length, lessons: pending.course.lessons, quizzes: pending.course.quizzes })
      : pending.newVault
      ? t('Möchte den Vault „{name}“ anlegen.', { name: pending.newVault })
      : pending.note
        ? t(pending.note.mode === 'replace' ? 'Möchte „{path}“ in „{vault}“ ersetzen.' : pending.note.mode === 'append' ? 'Möchte an „{path}“ in „{vault}“ anhängen.' : 'Möchte „{path}“ in „{vault}“ anlegen.', { path: pending.note.path, vault: pending.note.vault })
        : pending.code
          ? t('Möchte {language}-Code in der Sandbox ausführen (ohne Netz).', { language: pending.code.language === 'bash' ? 'Bash' : 'Python' })
          : pending.run
            ? t('Möchte ein Skript ausführen.')
            : pending.description || t('Möchte ein Werkzeug aufrufen.');
  if (pending.schedule) return <ScheduleApprovalBody pending={{ ...pending, schedule: pending.schedule }} busy={busy} onDecide={(d) => void decide(d)} />;
  const title = change ? t(CHANGE_TITLES[change.kind]) : pending.areas ? t('Kurskarte umbauen') : pending.course ? t('Kurs anlegen') : pending.newVault ? t('Vault anlegen') : pending.note ? t('Notiz schreiben') : pending.code ? codeTitle(pending.code) : pending.tool;
  return (
    <div className="ai-approval" role="group" aria-label={t('Freigabe für {tool}', { tool: pending.tool })}>
      <div className="ai-approval-head">
        {pending.run ? <SquareTerminal size={16} /> : pending.course || pending.areas ? <GraduationCap size={16} /> : pending.note || pending.newVault || change ? <NotebookPen size={16} /> : <ShieldCheck size={16} />}
        <span className="ai-approval-tool">{title}</span>
        <span className="ai-approval-source">{toolSourceName(pending)}</span>
        {pending.helper && <ApprovalHelper name={pending.helper} />}
      </div>
      <div className="ai-approval-what">{what}</div>
      {foreign && (
        <div className="ai-approval-foreign">
          {t('Dieser Chat liegt im geteilten Ordner „{folder}“ mit Anweisungen oder Wissen von {name}. Die KI möchte deine eigenen Daten lesen – alle im Ordner können die Antwort mitlesen.', { folder: foreign.folderName, name: foreign.by ?? t('einem früheren Mitglied') })}
        </div>
      )}
      {pending.code ? (
        <div className={`ai-approval-code ${pending.code.language === 'markdown' ? 'is-prose' : ''}`}>
          <AiMarkdown text={codeFence(pending.code)} />
          <CodeCut code={pending.code} />
        </div>
      ) : pending.areas ? (
        <CourseAreasCard card={pending.areas} />
      ) : pending.course ? (
        // 2.26 (T5): the outline instead of the arguments (the lessons' text would be pages of JSON).
        <ol className="ai-approval-course">
          {pending.course.chapters.map((c, i) => (
            <li key={i}>
              <b>{c.title}</b>
              <span className="faint"> · {c.lessons.join(' · ')}</span>
            </li>
          ))}
        </ol>
      ) : change ? (
        change.items.length > 0 && (
          <ul className="ai-approval-items">
            {change.items.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
            {change.more ? <li className="faint">{t('… und {n} weitere', { n: change.more })}</li> : null}
          </ul>
        )
      ) : (
        !pending.newVault && pending.args && pending.args !== '{}' && <pre className="ai-approval-args">{pending.args}</pre>
      )}
      <div className="ai-approval-actions">
        <span className="ai-split">
          <button className="btn primary small" disabled={busy} onClick={() => void decide(foreign ? 'chat' : 'allow')}>
            {foreign ? t('Für diesen Chat erlauben') : t('Erlauben')}
          </button>
          <button className="btn primary small ai-split-more" disabled={busy} aria-label={t('Erlauben für …')} aria-haspopup="menu" onClick={more}>
            <ChevronDown size={14} />
          </button>
        </span>
        <button className="btn small" disabled={busy} onClick={() => void decide('deny')}>
          {t('Ablehnen')}
        </button>
      </div>
    </div>
  );
}

/** 2.28 (C-7): the approval card of `course_areas` – what happens to the areas, then where each course goes. */
const AREA_COLOR_NAMES: Record<string, string> = { violet: 'Violett', blue: 'Blau', teal: 'Türkis', green: 'Grün', amber: 'Gelb', orange: 'Orange', red: 'Rot', pink: 'Rosa', gray: 'Grau' };
function CourseAreasCard({ card }: { card: AiCourseAreasCard }) {
  const dot = (color: string) => <span className={`ai-area-dot tone-${color}`} aria-label={t(AREA_COLOR_NAMES[color] ?? color)} />;
  const none = t('Ohne Bereich');
  return (
    <div className="ai-approval-areas">
      {card.steps.length > 0 && (
        <ul>
          {card.steps.map((st, i) => (
            <li key={i}>
              {st.op === 'create' ? (
                <>
                  {t('Neuer Bereich')} {dot(st.color)}
                  <b>{st.name}</b>
                </>
              ) : st.op === 'rename' ? (
                t('„{area}“ umbenennen in „{name}“', { area: st.area, name: st.name })
              ) : st.op === 'color' ? (
                <>
                  {t('Farbe von „{area}“:', { area: st.area })} {dot(st.color)}
                  {t(AREA_COLOR_NAMES[st.color] ?? st.color)}
                </>
              ) : st.op === 'move' ? (
                t('„{area}“ an Stelle {n} verschieben', { area: st.area, n: st.position + 1 })
              ) : (
                t('Leeren Bereich „{area}“ löschen', { area: st.area })
              )}
            </li>
          ))}
        </ul>
      )}
      {card.moves.length > 0 && (
        <table>
          <tbody>
            {card.moves.map((m) => (
              <tr key={m.course}>
                <td>
                  {m.course}
                  {m.planned && <small className="faint"> · {t('geplant')}</small>}
                </td>
                <td className="faint">{m.from ?? none}</td>
                <td>
                  <ArrowRight size={12} /> {m.to ?? none}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {/* 2.28 (C-11): links made and removed, planned topics that are a course. */}
      {!!card.links?.length && (
        <section>
          <h4>{t('Verknüpfen')}</h4>
          <ul>
            {card.links.map((l, i) => (
              <li key={i}>
                {l.from}
                {l.fromPlanned && <small className="faint"> · {t('geplant')}</small>} <ArrowRight size={12} /> {l.to}
                {l.toPlanned && <small className="faint"> · {t('geplant')}</small>}
                {l.why && <small className="ai-area-why">{l.why}</small>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!card.unlinks?.length && (
        <section>
          <h4>{t('Verknüpfung lösen')}</h4>
          <ul>
            {card.unlinks.map((l, i) => (
              <li key={i}>
                <s>
                  {l.from} → {l.to}
                </s>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!card.merges?.length && (
        <section>
          <h4>{t('Zusammenlegen')}</h4>
          <ul>
            {card.merges.map((m, i) => (
              <li key={i}>{t('„{topic}“ gilt als „{into}“', m)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export { useAttachmentUrl } from './images/urls';

// Chips of attachments and answer files open the preview (2.23); defined with it.
export { AttachmentChip };

/**
 * Files code of this answer made that are not shown under it (2.23.0, `show_files`): a link to the chat's files
 * dialog, only when there are such files.
 */
function MoreWorkspaceFiles({ chat, message }: { chat: AiChatDTO; message: AiMessageDTO }) {
  const shown = new Set(message.attachments.map((a) => a.path ?? a.name));
  const made = new Set((message.extra.steps ?? []).flatMap((s) => (s.kind === 'tool' && s.source === 'code' && s.tool === 'run_code' ? (s.files ?? []).map((f) => f.path ?? f.name) : [])));
  const more = [...made].filter((p) => !shown.has(p)).length;
  // Its own dialog: the answer also shows in the vault's AI panel, which has no chat menu.
  const [open, setOpen] = useState(false);
  if (!more) return null;
  return (
    <div className="ai-answer-more">
      <button type="button" className="ai-link" onClick={() => setOpen(true)}>
        <FolderOpen size={13} />
        {tn(more, '1 weitere Datei im Arbeitsordner', '{n} weitere Dateien im Arbeitsordner')}
      </button>
      {open && <ChatFilesDialog chatId={chat.id} onClose={() => setOpen(false)} />}
    </div>
  );
}

function Variants({ chat, message }: { chat: AiChatDTO; message: AiMessageDTO }) {
  // Locked while an answer of the chat runs (Q-48): switching would take the running answer out of view.
  const busy = useAi((s) => isChatBusy(chat, s.streams));
  const sibs = siblings(chat.messages, message);
  if (sibs.length < 2) return null;
  const i = sibs.findIndex((m) => m.id === message.id);
  return (
    <span className="ai-variants">
      <button className="icon-btn small" disabled={busy || i === 0} aria-label={t('Vorherige Variante')} onClick={() => switchVariant(message, -1)}>
        <ChevronLeft size={14} />
      </button>
      <span className="ai-variant-count">
        {i + 1}/{sibs.length}
      </span>
      <button className="icon-btn small" disabled={busy || i === sibs.length - 1} aria-label={t('Nächste Variante')} onClick={() => switchVariant(message, 1)}>
        <ChevronRight size={14} />
      </button>
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="icon-btn small"
      title={t('Kopieren')}
      aria-label={t('Nachricht kopieren')}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

/**
 * An answer into a note (2.18.2, Q-76): in a vault's AI panel "In Notiz einfügen" (at the cursor, appended at the
 * end, in place of the selection) into the open note; in the AI mode "Als Notiz speichern …" for this answer alone.
 */
function AnswerToNote({ chat, message, text }: { chat: AiChatDTO; message: AiMessageDTO; text: string }) {
  // The panel sits in a vault's workspace; the AI mode has none.
  const ws = useContext(WorkspaceContext);
  const menuOpen = useMenuOpen();
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!menuOpen) setOpened(false);
  }, [menuOpen]);
  if (!ws)
    return (
      <button className="icon-btn small" title={t('Als Notiz speichern …')} aria-label={t('Antwort als Notiz speichern')} onClick={() => saveAnswerAsNote(chat, message)}>
        <NotebookPen size={14} />
      </button>
    );
  const open = (e: React.MouseEvent) => {
    const st = ws.getState();
    // Read-only, protected, offline or no note: said at once instead of a menu whose entries would all fail (Q-12).
    const problem = openNoteProblem(st);
    if (problem) return void toast(problem, 'error');
    // The note it was opened for: another one open by the time an entry is picked writes nothing.
    const path = st.activePath();
    const put = (mode: AnswerInsertMode) => insertAnswerIntoNote(ws.getState(), text, mode, path);
    openMenu(e, [
      { label: t('Am Cursor einfügen'), icon: <TextCursorInput size={14} />, onClick: () => put('cursor') },
      { label: t('Am Ende anhängen'), icon: <ArrowDownToLine size={14} />, onClick: () => put('append') },
      noteHasSelection(st) && { label: t('Auswahl ersetzen'), icon: <Replace size={14} />, onClick: () => put('replace') },
    ]);
    setOpened(true);
  };
  return (
    <button className="icon-btn small" title={t('In Notiz einfügen')} aria-label={t('Antwort in die Notiz einfügen')} aria-haspopup="menu" aria-expanded={opened && menuOpen} onClick={open}>
      <FilePlus2 size={14} />
    </button>
  );
}

/** Under the newest answer when older messages no longer fit the context window (2.18.2, Q-82). */
export function ContextTrimmed() {
  const ws = useContext(WorkspaceContext);
  return (
    <div className="ai-stopped faint ai-context-trimmed">
      <span>{t('Ältere Nachrichten passen nicht mehr in den Kontext.')}</span>
      <button className="btn small" onClick={() => (ws ? void openChat(null, { stay: true }) : navigate({ name: 'ai', chatId: null }))}>
        <SquarePen size={13} /> {t('Neuen Chat beginnen')}
      </button>
    </div>
  );
}

/* ---------------- parts of an answer ---------------- */

/**
 * A finished round of thinking: collapsed line, expandable (like Open WebUI and ChatGPT). An answer can have
 * several (the model thinks again after writing or searching); each sits where it happened, with its searches.
 */
function Reasoning({ block, open, onToggle, live = false }: { block: Extract<AiAnswerBlock, { kind: 'thoughts' }>; open: boolean; onToggle: () => void; live?: boolean }) {
  const searches = block.items.filter((i) => i.kind === 'search').length;
  const tools = block.items.filter((i) => i.kind === 'tool').length;
  // With tools it "worked" (thinking, the tools' time and the model's time before each call), else it thought
  // (with the searches' time, the model's included; 2.16.0).
  const ms = (block.ms ?? 0) + block.items.reduce((sum, i) => sum + (i.kind === 'tool' ? (i.step.ms ?? 0) + (i.step.waitMs ?? 0) : i.kind === 'search' ? (i.ms ?? 0) : 0), 0);
  const secs = tools || searches ? (ms ? Math.max(1, Math.round(ms / 1000)) : null) : block.ms != null ? Math.max(1, Math.round(block.ms / 1000)) : null;
  const label = live
    ? t('Arbeitsschritte')
    : tools
      ? secs
        ? t('Hat {n} s gearbeitet', { n: secs })
        : null
      : secs
        ? t('Hat {n} s nachgedacht', { n: secs })
        : block.text
          ? t('Gedanken')
          : t('Websuche');
  // While it runs the thoughts show in the status line at the bottom: here only the steps.
  const items = live ? block.items.filter((i) => i.kind !== 'thought') : block.items;
  if (!items.length) return null;
  const counts = [
    searches > 0 && (block.text || tools) ? (searches === 1 ? t('1 Suche') : t('{n} Suchen', { n: searches })) : null,
    tools > 0 ? (tools === 1 ? t('1 Werkzeug') : t('{n} Werkzeuge', { n: tools })) : null,
  ].filter(Boolean);
  return (
    <div className={`ai-reasoning ${open ? 'is-open' : ''} ${live ? 'is-live' : ''}`}>
      <button type="button" className="ai-reasoning-toggle" aria-expanded={open} onClick={onToggle}>
        {tools ? <Wrench size={14} /> : block.text ? <Brain size={14} /> : <Globe size={14} />}
        <span>{[label, ...counts].filter(Boolean).join(' · ')}</span>
        <ChevronDown size={14} className="ai-reasoning-chevron" />
      </button>
      <Reveal show={open}>
        <div className="ai-reasoning-body">
          <Timeline items={items} live={live} />
        </div>
      </Reveal>
    </div>
  );
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

function Sources({ message }: { message: AiMessageDTO }) {
  const { searchQueries, searchError } = message.extra;
  // Notes of the vaults (2.19, K2) are listed on their own ("Aus dem Vault"), the web pages here.
  const sources = (message.extra.sources ?? []).filter((s) => !s.note);
  const notes = <NoteSources message={message} />;
  if (!sources.length && !searchError) return notes;
  return (
    <>
    {notes}
    <div className="ai-sources">
      {searchError ? (
        <div className="ai-sources-note">
          <Globe size={13} /> {t('Websuche: {message}', { message: t(searchError) })}
        </div>
      ) : (
        <>
          <div className="ai-sources-note">
            <Globe size={13} />
            {searchQueries?.length ? t('Gesucht nach {q}', { q: quoted(searchQueries) }) : t('Quellen')}
          </div>
          <div className="ai-source-list">
            {sources.map((s) => (
              <a
                key={s.n}
                className="ai-source"
                href={s.url}
                title={`${s.title}\n${s.url}${s.snippet ? `\n\n${s.snippet}` : ''}`}
                onClick={(e) => {
                  e.preventDefault();
                  openExternal(s.url);
                }}
              >
                <span className="ai-source-n">{s.n}</span>
                <span className="ai-source-text">
                  <span className="ai-source-title">{s.title}</span>
                  <span className="ai-source-host">{host(s.url)}</span>
                </span>
              </a>
            ))}
          </div>
        </>
      )}
    </div>
    </>
  );
}

function FollowUps({ items }: { items: string[] }) {
  return (
    <div className="ai-followups" aria-label={t('Folgefragen')}>
      {items.map((q) => (
        <button key={q} type="button" className="ai-followup" onClick={() => askSuggestion(q)}>
          <ArrowRight size={14} />
          <span>{q}</span>
        </button>
      ))}
    </div>
  );
}


/**
 * The answer's "i" (2.21: input and output apart – before only the output, summed over all tool rounds, read as the
 * whole use): model, time, speed; the input of the last call (what the window held, cache part); the output; tool
 * rounds; and everything processed over all calls when that differs.
 */
export function answerInfo(message: AiMessageDTO): string {
  const n = (x: number) => x.toLocaleString(locale());
  const u = message.extra.usage;
  const head = [message.modelName, message.durationMs != null && secondsText(message.durationMs), tokensPerSecond(message.tokensOut, message.durationMs, locale()), message.extra.edited && t('bearbeitet')].filter(Boolean).join(' · ');
  const lines = [
    head,
    u?.context && (u.cached ? t('Kontext beim letzten Aufruf: {n} Tokens (davon {c} aus dem Cache)', { n: n(u.context), c: n(u.cached) }) : t('Kontext beim letzten Aufruf: {n} Tokens', { n: n(u.context) })),
    message.tokensOut != null && t('Ausgabe: {n} Tokens', { n: n(message.tokensOut) }),
    !!u?.turns && tn(u.turns, '1 Werkzeugrunde', '{n} Werkzeugrunden'),
    message.tokensIn != null &&
      message.tokensIn !== u?.context &&
      (u?.cachedIn
        ? t('Eingabe über alle Aufrufe: {n} Tokens (davon {c} aus dem Cache, günstiger)', { n: n(message.tokensIn), c: n(u.cachedIn) })
        : t('Eingabe über alle Aufrufe: {n} Tokens', { n: n(message.tokensIn) })),
    !!message.extra.contextTrimmed && tn(message.extra.contextTrimmed, '1 ältere Nachricht nicht mitgeschickt', '{n} ältere Nachrichten nicht mitgeschickt'),
  ];
  return lines.filter(Boolean).join('\n');
}

function Remembered({ chat, message }: { chat: AiChatDTO; message: AiMessageDTO }) {
  const items = message.extra.memories ?? [];
  // 2.24: an own category is shown by its name; the list is loaded once when one appears.
  const categories = useMemoryCategories((s) => s.list);
  const own = items.some((m) => m.category?.startsWith('u:'));
  useEffect(() => {
    if (own) void loadMemoryCategories();
  }, [own]);
  if (!items.length) return null;
  return (
    <div className="ai-remembered">
      <Brain size={14} />
      <div className="ai-remembered-list">
        {items.map((m) => (
          <div key={m.id} className="ai-remembered-item">
            {m.category && <span className="ai-memory-topic">{memoryPlaceLabel(m, categories)}</span>}
            <span title={m.replaced ? t('Ersetzt: {text}', { text: m.replaced }) : undefined}>{m.replaced ? t('Aktualisiert: {text}', { text: m.content }) : t('Gemerkt: {text}', { text: m.content })}</span>
            <button type="button" className="link-btn" onClick={() => void forgetMemory(chat.id, message.id, m.id)}>
              {t('Rückgängig')}
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="link-btn ai-remembered-manage" onClick={() => useApp.getState().openSettings('ai-memory')}>
        {t('Gedächtnis verwalten')}
      </button>
    </div>
  );
}

/* ---------------- messages ---------------- */

/**
 * Time of a message beside its actions (2.18.2, A-5); tooltip and accessible name carry the full date (and how long an
 * answer took). Not focusable: a native tooltip does not open on keyboard focus, screen readers read the label.
 */
function MessageTime({ message }: { message: AiMessageDTO }) {
  const at = toInstant(message.createdAt);
  const took = message.role === 'assistant' && message.durationMs != null ? t('Antwortzeit: {time}', { time: secondsText(message.durationMs) }) : null;
  const title = took ? `${fullDateTime(at)} · ${took}` : fullDateTime(at);
  return (
    <time className="ai-msg-time" dateTime={at.toISOString()} title={title} aria-label={title}>
      {clockTime(at)}
    </time>
  );
}

/** Divider between the days of a conversation ("Heute", "Gestern", a date). */
export function DayDivider({ label }: { label: string }) {
  return (
    <div className="ai-day" role="separator" aria-label={label}>
      <span>{label}</span>
    </div>
  );
}

/** The visible messages of a chat with dividers between days (chat view and the AI panel in the vault). */
export function ChatMessages({ chat, messages, streams, busy }: { chat: AiChatDTO; messages: AiMessageDTO[]; streams: Record<string, StreamInfo>; busy: boolean }) {
  const breaks = dayBreaks(messages);
  return (
    <>
      {messages.map((m, i) => {
        // Two answers of a comparison not decided yet (2.19, K11): side by side instead of one.
        const pair = m.role === 'assistant' ? arenaPair(chat.messages, m) : null;
        return (
          <Fragment key={m.id}>
            {breaks[i] && <DayDivider label={breaks[i]} />}
            {m.role === 'user' ? (
              <UserMessage chat={chat} message={m} busy={busy} />
            ) : pair?.open ? (
              <ArenaPair chat={chat} left={pair.left} right={pair.right} streams={streams} />
            ) : (
              <AssistantMessage chat={chat} message={m} stream={streams[m.id]} isLast={i === messages.length - 1} />
            )}
            {/* A fork (2.25): where the copy of the original ends. */}
            {m.id === chat.forkOf?.atMessageId && <ForkMark chat={chat} />}
          </Fragment>
        );
      })}
      <QuoteButton />
    </>
  );
}

/** Text area of an inline edit (question or answer); Mod+Enter saves, Esc cancels. */
function EditBox({ initial, label, saveLabel, onSave, onCancel, busy }: { initial: string; label: string; saveLabel: string; onSave: (text: string) => void; onCancel: () => void; busy?: boolean }) {
  const [draft, setDraft] = useState(initial);
  const area = useRef<HTMLTextAreaElement>(null);
  const fit = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, window.innerHeight * 0.6)}px`;
  };
  useEffect(() => {
    if (!area.current) return;
    area.current.focus();
    fit(area.current);
  }, []);
  const save = () => draft.trim() && onSave(draft.trim());
  return (
    <div className="ai-edit">
      <textarea
        ref={area}
        className="input"
        aria-label={label}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          fit(e.target);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
        }}
      />
      <div className="ai-edit-actions">
        <button className="btn small" onClick={onCancel}>
          {t('Abbrechen')}
        </button>
        <button className="btn small primary" disabled={!draft.trim() || busy} onClick={save}>
          {saveLabel}
        </button>
      </div>
    </div>
  );
}

/** A sent question with its "@Name" of helpers as chips in their icon and tone (2.32, F-16; other text stays text). */
function MentionText({ text }: { text: string }) {
  const helpers = useAiHelpers((st) => st.helpers);
  const mentions = useMemo(() => helperMentions(text, helpers), [text, helpers]);
  if (!mentions.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let pos = 0;
  for (const [i, m] of mentions.entries()) {
    parts.push(text.slice(pos, m.from));
    parts.push(
      <HelperHover key={i} name={m.helper.name} className={`ai-mention ${helperTone(m.helper.color)}`}>
        <HelperIcon icon={m.helper.icon} size={13} />
        {/* The "@" stays in the text (copying the question keeps it), the chip shows the name. */}
        <span className="sr-only">@</span>
        {text.slice(m.from + 1, m.to)}
      </HelperHover>,
    );
    pos = m.to;
  }
  parts.push(text.slice(pos));
  return <>{parts}</>;
}

export const UserMessage = memo(function UserMessage({ chat, message, busy }: { chat: AiChatDTO; message: AiMessageDTO; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  // ↑ in the empty input asks for this question to be edited (Q-53).
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === message.id && !busy && chatAccess(chat) === 'own') setEditing(true);
    };
    window.addEventListener(EDIT_MESSAGE_EVENT, on);
    return () => window.removeEventListener(EDIT_MESSAGE_EVENT, on);
  }, [message.id, busy]);
  // Someone else's chat (2.25, package B): read only – no editing, nothing into the own memory from here.
  const reader = chatAccess(chat) !== 'own';
  const memoryOn = useAi((s) => s.config?.memory ?? false) && !chat.temporary && !reader;
  // 2.22: a goal's later turns are a thin line, not a question of the user; corrections and queued questions are marked.
  const mark = userMark(message);
  if (mark?.kind === 'turn')
    return (
      <div className="ai-auto-turn" role="separator" aria-label={mark.label} data-message={message.id}>
        <span>
          <RefreshCw size={12} aria-hidden />
          {mark.label}
        </span>
      </div>
    );
  return (
    <div className="ai-msg ai-msg-user" data-message={message.id}>
      {mark?.kind === 'correction' && (
        <span className="ai-msg-correction" title={t('Hat die Antwort davor unterbrochen')}>
          <CornerDownRight size={12} aria-hidden />
          {t('Korrektur')}
        </span>
      )}
      {mark?.kind === 'queued' && (
        <span className="ai-msg-correction is-queued" title={t('Gesendet, als die Antwort davor fertig war')}>
          <ListOrdered size={12} aria-hidden />
          {t('Eingereiht')}
        </span>
      )}
      {message.attachments.length > 0 && (
        <div className="ai-attachments">
          {message.attachments.map((a) => (
            <AttachmentChip key={a.id} a={a} />
          ))}
        </div>
      )}
      <FilesDeleted names={message.extra.filesDeleted} />
      {/* The passage of an earlier answer this question quotes (2.21). */}
      {message.extra.quote && !editing && (
        <div className="ai-quote is-sent" title={t('Zitat aus einer Antwort')}>
          <Quote size={13} aria-hidden />
          <span className="ai-quote-text">{message.extra.quote.text}</span>
        </div>
      )}
      {editing ? (
        <EditBox
          initial={message.content}
          label={t('Nachricht bearbeiten')}
          saveLabel={t('Senden')}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(text) => {
            setEditing(false);
            void editQuestion(message, text).catch(() => undefined);
          }}
        />
      ) : (
        message.extra.uiInput ? (
          // Values sent by an interactive view (2.20): the chip instead of the JSON for the model.
          <div className="ai-bubble iu-sent" title={message.content}>
            {message.extra.uiInput.kind === 'app' ? <AppWindow size={14} /> : <SlidersHorizontal size={14} />}
            <span>
              <b>{t('Eingaben aus „{title}“', { title: message.extra.uiInput.title })}</b>
              {message.extra.uiInput.summary && <span className="iu-sent-summary">{message.extra.uiInput.summary}</span>}
            </span>
          </div>
        ) : (message.content || !!message.extra.options?.skills?.length) && (
          <div className="ai-bubble">
            {mark?.kind === 'goal' && (
              <span className="ai-skill-chip is-sent" title={t('Ziel des Chats')}>
                <Target size={12} />
                {tx('goal', 'Ziel')}
              </span>
            )}
            {message.extra.options?.skills?.map((k) => (
              <span key={k.id} className="ai-skill-chip is-sent" title={t('Skill')}>
                <Sparkles size={12} />
                {k.name}
              </span>
            ))}
            <MentionText text={message.content} />
          </div>
        )
      )}
      {message.extra.context && !editing && (
        <div className="ai-tl-notes ai-msg-context">
          <button
            type="button"
            className="ai-tl-note"
            title={t('{path} in „{vault}“ öffnen', { path: message.extra.context.path, vault: message.extra.context.vaultName })}
            onClick={() => navigate({ name: 'vault', vaultId: message.extra.context!.vaultId, path: message.extra.context!.path })}
          >
            <FileText size={12} />
            <span>{message.extra.context.title}</span>
            <span className="faint">· {message.extra.context.selection ? t('Auswahl') : message.extra.context.vaultName}</span>
          </button>
        </div>
      )}
      {/* Notes and folders the question carried (2.19, K1). */}
      {!editing && <QuestionNotes contexts={message.extra.contexts} />}
      {(message.extra.options?.webSearch || message.extra.options?.vaultKnowledge || message.extra.options?.effort || message.extra.options?.think === false) && !editing && (
        <div className="ai-msg-flags">
          {message.extra.options.webSearch && (
            <span>
              <Globe size={12} /> {t('Mit Websuche')}
            </span>
          )}
          {message.extra.options.vaultKnowledge && (
            <span>
              <Library size={12} /> {t('Mit Vault-Wissen')}
            </span>
          )}
          {message.extra.options.think === false ? (
            <span>
              <Brain size={12} /> {t('Ohne Nachdenken')}
            </span>
          ) : (
            message.extra.options.effort && (
              <span>
                <Brain size={12} /> {t('Nachdenken: {level}', { level: t(EFFORT_NAMES[message.extra.options.effort]) })}
              </span>
            )
          )}
        </div>
      )}
      {!editing && (
        <div className="ai-msg-actions">
          <MessageTime message={message} />
          <Variants chat={chat} message={message} />
          <CopyButton text={message.content} />
          {!reader && (
            <button className="icon-btn small" title={t('Bearbeiten')} aria-label={t('Nachricht bearbeiten')} disabled={busy} onClick={() => setEditing(true)}>
              <Pencil size={14} />
            </button>
          )}
          {memoryOn && message.content && (
            <button
              className="icon-btn small"
              title={t('Im Gedächtnis speichern')}
              aria-label={t('Im Gedächtnis speichern')}
              onClick={async () => {
                const text = await prompt({
                  title: t('Im Gedächtnis speichern'),
                  label: t('Was soll sich die KI über dich merken?'),
                  value: message.content.slice(0, 1000),
                  multiline: true,
                  maxLength: 1000,
                  okLabel: t('Speichern'),
                });
                if (text?.trim()) await rememberText(text.trim());
              }}
            >
              <Brain size={14} />
            </button>
          )}
          <MessageMore chat={chat} message={message} />
        </div>
      )}
    </div>
  );
});

/**
 * "…" of a question or a finished answer (2.25): "Ab hier forken" – a chat of its own with the conversation up to
 * here, opened right away (in the vault's AI panel it stays there).
 */
function MessageMore({ chat, message }: { chat: AiChatDTO; message: AiMessageDTO }) {
  const ws = useContext(WorkspaceContext);
  const [opened, setOpened] = useState(false);
  const menuOpen = useMenuOpen();
  useEffect(() => {
    if (!menuOpen) setOpened(false);
  }, [menuOpen]);
  if (!canForkAt(message)) return null;
  return (
    <button
      className={`icon-btn small ${opened && menuOpen ? 'active' : ''}`}
      title={t('Weitere Aktionen')}
      aria-label={message.role === 'user' ? t('Weitere Aktionen zur Nachricht') : t('Weitere Aktionen zur Antwort')}
      aria-haspopup="menu"
      aria-expanded={opened && menuOpen}
      onClick={(e) => {
        openMenu(e, [{ label: t('Ab hier forken'), icon: <GitFork size={14} />, onClick: () => void forkChat(chat.id, message.id, { stay: !!ws }) }]);
        setOpened(true);
      }}
    >
      <MoreHorizontal size={14} />
    </button>
  );
}

/** The question of `ask_user` is over (answered, skipped, or the answer ended without it). */
const askAnswered = (m: AiMessageDTO) => !!m.extra.pendingAsk && (m.extra.pendingAsk.answer !== undefined || !!m.extra.pendingAsk.skipped || m.status !== 'streaming');

/** `arena` (2.19, K11): one of two answers side by side – without variants, "regenerate" and thumbs (the choice rates). */
export const AssistantMessage = memo(function AssistantMessage({ chat, message, stream, isLast, arena = false }: { chat: AiChatDTO; message: AiMessageDTO; stream: StreamInfo | undefined; isLast: boolean; arena?: boolean }) {
  const config = useAi((s) => s.config);
  const busy = useAi((s) => Object.values(s.streams).some((x) => x.chatId === chat.id));
  const claudeStyle = useSettings((s) => s.settings.ai.statusMessages) && (config?.statusMessages ?? true);
  // Each round of thinking is unfolded or not while it runs and afterwards alike (one switch per round).
  const showReasoning = useSettings((s) => s.settings.ai.showReasoning);
  const [openRounds, setOpenRounds] = useState<Record<number, boolean>>({});
  const isOpen = (i: number) => openRounds[i] ?? showReasoning;
  const toggleRound = (i: number) => setOpenRounds((o) => ({ ...o, [i]: !(o[i] ?? showReasoning) }));
  const [editing, setEditing] = useState(false);
  /** "Was war nicht gut?" after thumbs down (2.19, K12). */
  const [why, setWhy] = useState(false);
  // The steps show while it works (folded on request).
  const [liveSteps, setLiveSteps] = useState(true);
  const running = message.status === 'streaming';
  // The status line shows while nothing arrives: before the first token and after a targeted 1500 ms pause (R7-A02).
  const [paused, setPaused] = useState(false);
  const lastDeltaAt = stream?.lastDeltaAt;
  useEffect(() => {
    if (!running || lastDeltaAt == null) {
      setPaused(false);
      return;
    }
    const rem = 1500 - (Date.now() - lastDeltaAt);
    if (rem <= 0) {
      setPaused(true);
      return;
    }
    setPaused(false);
    const id = setTimeout(() => setPaused(true), rem);
    return () => clearTimeout(id);
  }, [running, lastDeltaAt]);
  // Thoughts, text and searches in their order (like ChatGPT: thinking again after writing gets its own block); text
  // before tool calls folds into the steps once newer text follows.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const blocks = useMemo(() => foldAnswerBlocks(answerBlocks(message)), [message.content, message.reasoning, message.reasoningMs, message.extra.steps]);
  // What the answer shows (without text folded into its steps): copied, read aloud and edited (Q-44).
  const shown = visibleAnswerText(message, blocks);
  const cut = interruptedActions(message, isLast);
  const out = answerOut(message, shown);
  const thinking = running && blocks.at(-1)?.kind === 'thoughts';
  // Also while the model searches in the middle of its answer (web search as a tool).
  const waiting = running && !thinking && (!blocks.length || !!stream?.phase || paused);
  const lastText = blocks.map((b) => b.kind).lastIndexOf('text');
  // Text written after a round of steps: once it is more than a short line before the next call, it is the answer –
  // the steps fold away softly then (2.16.0, like ChatGPT), not only when everything is done.
  const textAfter = (i: number) => blocks.slice(i + 1).reduce((n, b) => n + (b.kind === 'text' ? b.text.length : 0), 0);
  const liveRound = (b: AiAnswerBlock, i: number) =>
    b.kind === 'thoughts' && ((thinking && i === blocks.length - 1) || (running && b.items.some((x) => x.kind !== 'thought') && textAfter(i) < ANSWER_STARTED));
  const info = answerInfo(message);
  // 2.32 (F): the answer used results of helpers – named above its text (seen at a glance, not only in the steps).
  const helperRuns = running ? [] : (message.extra.steps ?? []).flatMap((st) => (st.kind === 'tool' && st.helper && st.state === 'done' ? [st.helper] : []));
  const helpersUsed = [...new Set(helperRuns.map((h) => h.name))];
  // One helper: its icon and tone (F-17); several: the robot in teal.
  const soleHelper = helpersUsed.length === 1 ? helperRuns[0] : null;
  const regenMenu = (e: React.MouseEvent) => {
    const models = config?.models ?? [];
    if (models.length < 2) return void regenerate(message);
    openMenu(e, [
      { label: t('Erneut erzeugen'), icon: <RefreshCw size={14} />, onClick: () => void regenerate(message) },
      'separator',
      ...models.map((m) => ({ label: t('Mit {name}', { name: m.name }), onClick: () => void regenerate(message, m.id) })),
      // Both answers side by side, to pick the better one (2.19, K11).
      message.status !== 'error' && message.extra.image === undefined && 'separator',
      message.status !== 'error' && message.extra.image === undefined && compareEntry(message, (id) => void compareAnswer(message, id)),
    ]);
  };
  const sources: AiSource[] = message.extra.sources ?? [];
  // Files of the whole chat (uploads and those of answers): named in the text, they download with a click.
  const chatFiles = useMemo(() => chat.messages.flatMap((m) => m.attachments), [chat.messages]);
  // Without a stream in this tab (reload): a waiting approval still says so (Q-49).
  const fallbackStream: StreamInfo = streamWithout(chat.id, message);
  // Someone else's chat (2.25, package B): read, copy, read aloud, save as a note and fork – nothing that writes to it
  // (editing, rating, regenerating, going on, stopping, follow-up questions; the server would answer 404).
  const reader = chatAccess(chat) !== 'own';
  const actions = reader ? { ...answerActions(message, isLast), edit: false, regenerate: false, continueCut: false } : answerActions(message, isLast);
  return (
    <div className={`ai-msg ai-msg-assistant ${running ? 'is-streaming' : ''}`} data-message={message.id} data-status={message.status}>
      <Sources message={message} />
      {message.extra.pendingAsk && askAnswered(message) && <AskCard message={message} />}
      {/* Each round of steps: open while it runs, afterwards folded into "Hat … gearbeitet"; text in between. The status line stays at the bottom. */}
      {/* Views of the answer show pictures of this chat by name (2.20, image component). */}
      <UiChatFiles.Provider value={chatFiles}>
        {blocks.map((b, i) =>
          b.kind === 'thoughts' ? (
            // While it works the steps show open (thoughts in the status line); then they fold into one line.
            // Views of MCP tools (MCP Apps, 2.20) stand under their round, also when it is folded.
            <Fragment key={i}>
              {liveRound(b, i) ? <Reasoning block={b} open={liveSteps} onToggle={() => setLiveSteps(!liveSteps)} live /> : <Reasoning block={b} open={isOpen(i)} onToggle={() => toggleRound(i)} />}
              <McpAppCards message={message} items={b.items} approval={(pending, decide) => <ApprovalCard pending={pending} onDecide={decide} />} />
            </Fragment>
          ) : editing ? null : (
            <Fragment key={i}>
              {i === lastText && helpersUsed.length > 0 && (
                <div className={`ai-from-helper ${helperTone(soleHelper?.color)}`}>
                  <HelperIcon icon={soleHelper?.icon} size={13} /> {t('mit Ergebnis von')}{' '}
                  {helpersUsed.map((name, j) => (
                    <Fragment key={name}>
                      {j > 0 && ', '}
                      <HelperHover name={name} snapshot={helperRuns.find((h) => h.name === name)}>
                        {t('Helfer {name}', { name })}
                      </HelperHover>
                    </Fragment>
                  ))}
                </div>
              )}
              <AnswerText message={message} text={b.text} streaming={running && !waiting && i === lastText} sources={sources} files={chatFiles} notes={message.extra.knowledge?.notes} />
            </Fragment>
          ),
        )}
      </UiChatFiles.Provider>
      {editing && (
        <EditBox
          initial={shown}
          label={t('Antwort bearbeiten')}
          saveLabel={t('Speichern')}
          onCancel={() => setEditing(false)}
          onSave={(text) => {
            setEditing(false);
            void editAnswer(message, text);
          }}
        />
      )}
      {/* Pictures (of an image model or the image tool) in a grid with their actions; other files for download. */}
      <AnswerImages files={message.attachments.filter((a) => a.kind === 'image')} chat={chat} message={message} />
      {message.attachments.some((a) => a.kind !== 'image') && <AnswerFiles files={message.attachments.filter((a) => a.kind !== 'image')} />}
      <FilesDeleted names={message.extra.filesDeleted} />
      <MoreWorkspaceFiles chat={chat} message={message} />
      {running && stream && <ImageForming stream={stream} />}
      {!running && message.extra.image && <ImageAnswerBar chat={chat} message={message} />}
      <Reveal show={running && !!message.extra.pendingApproval}>
        {message.extra.pendingApproval && <ApprovalCard message={message} pending={message.extra.pendingApproval} />}
      </Reveal>
      {/* A question of the model (2.20, ask_user): the form while it waits (answered, its line stands above the answer). */}
      {message.extra.pendingAsk && !askAnswered(message) && <AskCard message={message} />}
      <Reveal show={thinking || waiting}>
        {thinking ? (
          <ThinkingIndicator stream={stream ?? fallbackStream} claudeStyle={claudeStyle} thoughts={(blocks.at(-1) as Extract<AiAnswerBlock, { kind: 'thoughts' }>).text} open={isOpen(blocks.length - 1)} onToggle={() => toggleRound(blocks.length - 1)} thinking canStop={!reader} scope={arena ? message.id : 'main'} />
        ) : (
          <ThinkingIndicator stream={stream ?? fallbackStream} claudeStyle={claudeStyle} thoughts="" open={false} onToggle={() => undefined} canStop={!reader} scope={arena ? message.id : 'main'} />
        )}
      </Reveal>
      {message.status === 'error' && !cut.interrupted && (
        <div className="ai-error" role="alert">
          {/* The server's message in the language of the interface (Q-129). */}
          {t('Fehler: {message}', { message: message.error ? t(message.error) : t('Unbekannter Fehler') })}
          {!reader && (
            <button className="btn small" onClick={() => void regenerate(message)}>
              <RefreshCw size={13} /> {t('Erneut versuchen')}
            </button>
          )}
        </div>
      )}
      {/* Cut off by a restart of the server, not stopped by the user (Q-128): go on or try again. */}
      {!running && cut.interrupted && (
        <div className="ai-stopped faint ai-interrupted" role="status">
          <span>{t('Unterbrochen: Der Server wurde während der Antwort neu gestartet.')}</span>
          {cut.continue && !reader && (
            <button className="btn small" disabled={busy} onClick={() => askSuggestion(t('Mach weiter'))}>
              <ArrowRight size={13} /> {continueLabel()}
            </button>
          )}
          {!reader && (
            <button className="btn small" disabled={busy} onClick={() => void regenerate(message)}>
              <RefreshCw size={13} /> {t('Erneut versuchen')}
            </button>
          )}
        </div>
      )}
      {message.status === 'stopped' &&
        (interruptedByCorrection(chat.messages, message) ? (
          <div className="ai-stopped faint ai-interrupted">
            <CornerDownRight size={13} aria-hidden />
            <span>{t('Unterbrochen – deine Korrektur folgt')}</span>
          </div>
        ) : (
          <div className="ai-stopped faint">{t('Gestoppt')}</div>
        ))}
      {/* The end of a reached goal (2.22): under the last answer, with the model's summary. */}
      {!running && isLast && !arena && chat.goal?.status === 'done' && <GoalDone goal={chat.goal} />}
      {!running && message.extra.truncated && (
        <div className="ai-stopped faint ai-truncated">
          <span>{t('Abgeschnitten: Die Token-Grenze ist erreicht. Abhilfe: „Max. Tokens der Antwort“ bzw. die Kontextlänge des Modells erhöhen (bei Ollama gilt sonst die Vorgabe der Modelfile).')}</span>
          {/* Like after the limit of tool calls: the answer goes on (Q-51). */}
          {actions.continueCut && (
            <button className="btn small" disabled={busy} onClick={() => askSuggestion(t('Mach weiter'))}>
              <ArrowRight size={13} /> {continueLabel()}
            </button>
          )}
        </div>
      )}
      {!running && message.extra.toolLimit && (
        <div className="ai-stopped faint ai-tool-limit">
          <span>{t('Die Grenze für Werkzeug-Aufrufe in einer Antwort ist erreicht.')}</span>
          {isLast && !reader && (
            <button className="btn small" onClick={() => askSuggestion(t('Mach weiter'))}>
              <ArrowRight size={13} /> {continueLabel()}
            </button>
          )}
        </div>
      )}
      {!running && isLast && !!message.extra.contextTrimmed && <ContextTrimmed />}
      {running ? (
        !reader && (
          <div className="ai-msg-actions is-visible">
            <button className="btn small" onClick={() => void stopAnswers()}>
              <Square size={12} fill="currentColor" /> {t('Stoppen')}
            </button>
          </div>
        )
      ) : (
        !editing && (
          <div className={`ai-msg-actions ${isLast ? 'is-visible' : ''}`}>
            {!arena && <Variants chat={chat} message={message} />}
            {/* An answer that failed before saying anything: only "Erneut versuchen" (in its box), the info and the time (Q-50). */}
            {/* With the cited sources (Q-127). */}
            {actions.copy && <CopyButton text={out.copy} />}
            {/* Not for an answer of only pictures (no text to put into a note). Into a note with its sources (Q-127). */}
            {actions.copy && !!shown.trim() && <AnswerToNote chat={chat} message={message} text={out.note} />}
            {actions.readAloud && <ReadAloud id={message.id} text={shown} />}
            {actions.edit && (
              <button className="icon-btn small" title={t('Bearbeiten')} aria-label={t('Antwort bearbeiten')} disabled={busy} onClick={() => setEditing(true)}>
                <Pencil size={14} />
              </button>
            )}
            {/* Thumbs up/down (2.19, K12): for answers that said something. */}
            {!arena && !reader && message.status !== 'error' && (!!shown.trim() || message.attachments.length > 0) && <FeedbackButtons chat={chat} message={message} onDown={setWhy} />}
            {!arena && actions.regenerate && (
              <button className="icon-btn small" title={t('Neu erzeugen')} aria-label={t('Antwort neu erzeugen')} disabled={busy} onClick={regenMenu}>
                <RefreshCw size={14} />
              </button>
            )}
            {info && (
              <span className="icon-btn small ai-info" tabIndex={0} title={info} aria-label={info}>
                <Info size={14} />
              </span>
            )}
            {!arena && actions.copy && <MessageMore chat={chat} message={message} />}
            <MessageTime message={message} />
          </div>
        )
      )}
      {!running && !arena && !reader && why && message.feedback?.rating === -1 && <FeedbackWhy chat={chat} message={message} onClose={() => setWhy(false)} />}
      {!running && <Remembered chat={chat} message={message} />}
      <Reveal show={!running && isLast && !busy && !reader && (message.extra.followUps?.length ?? 0) > 0}>
        <FollowUps items={message.extra.followUps ?? []} />
      </Reveal>
    </div>
  );
});

/** Attachments deleted in the library "Dateien" (2.23): "Datei gelöscht" where they were. */
function FilesDeleted({ names }: { names?: string[] }) {
  if (!names?.length) return null;
  return (
    <div className="ai-files-gone faint">
      {names.map((n, i) => (
        <span key={`${n}-${i}`} className="ai-files-gone-item" title={n}>
          {t('Datei gelöscht')}: {n}
        </span>
      ))}
    </div>
  );
}
