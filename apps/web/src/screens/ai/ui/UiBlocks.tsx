import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  BookOpen,
  FilePlus2,
  FileCode2,
  Pin,
  PinOff,
  WandSparkles,
  Calculator,
  Calendar,
  ChartColumn,
  CircleCheck,
  Clock,
  Code,
  Copy,
  FileQuestion,
  Heart,
  List,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PiggyBank,
  RotateCcw,
  Sparkles,
  Table,
  Target,
  TriangleAlert,
  ClipboardList,
  ClipboardCopy,
  FileImage,
  ImageDown,
  Play,
  X,
} from 'lucide-react';
import { fenced, parseUiSpec, splitUiBlocks, t, tx, uiInputJson, type AiAttachment, type AiMessageDTO, type AiSource, type AiSourceNote, type UiSpec, type UiValue } from '@vault/shared';
import { AiMarkdown } from '../Markdown';
import { editUiBlock, saveUiState, sendUiInput, setUiVersion, useAi } from '../store';
import { openMenu } from '../../../components/ui';
import { chatAccess } from '../chat-ui';
import { copyText } from '../../../workspace/EditorMenu';
import { toast } from '../../../lib/store';
import { useSettings } from '../../../lib/settings';
import { UiView, type UiSendPayload } from './UiView';
import { AppView } from './AppView';
import { EditBar } from './EditBar';
import { keptState } from './kept-state';
import { exportBlockHtml, pinBlock, saveBlockAsNote, unpinBlock, type BlockRef } from './block-actions';
import { loadPinned, usePinned } from './gallery-actions';
import { splitHtmlPages } from './html-page';
import { copyCardImage, hasChart, saveCardPng, saveCardSvg } from './export-image';

/**
 * Text of an answer with its interactive views (2.20): Markdown parts go to `AiMarkdown`, ```vault-ui blocks become
 * view cards, ```vault-app blocks mini apps. A block still being written shows a placeholder; with the views switched
 * off (admin or the user's setting) blocks stay plain code.
 */

/** Set by the AI panel of a vault: questions sent by a view stay in the panel (no jump to the AI mode). */
export const UiStayContext = createContext(false);

const ICONS: Record<string, ReactNode> = {
  calculator: <Calculator size={15} />,
  chart: <ChartColumn size={15} />,
  list: <List size={15} />,
  check: <CircleCheck size={15} />,
  calendar: <Calendar size={15} />,
  map: <MapIcon size={15} />,
  quiz: <FileQuestion size={15} />,
  table: <Table size={15} />,
  clock: <Clock size={15} />,
  money: <PiggyBank size={15} />,
  heart: <Heart size={15} />,
  book: <BookOpen size={15} />,
  target: <Target size={15} />,
  sparkles: <Sparkles size={15} />,
  form: <ClipboardList size={15} />,
};

/** Whether views render (admin switch and the user's default); off: blocks stay code. */
export function useViewsOn(): { ui: boolean; apps: boolean } {
  const tools = useAi((s) => s.config?.tools);
  const ai = useSettings((s) => s.settings.ai);
  return {
    ui: tools?.ui !== false && ai.toolsUi !== false,
    apps: tools?.apps !== false && ai.toolsApps !== false,
  };
}

export function AnswerText({
  message,
  text,
  streaming,
  sources,
  files,
  notes,
}: {
  message: AiMessageDTO;
  text: string;
  streaming: boolean;
  sources?: AiSource[];
  files?: AiAttachment[];
  notes?: AiSourceNote[];
}) {
  const on = useViewsOn();
  const segments = useMemo(() => splitUiBlocks(text), [text]);
  // Blocks are numbered over the whole answer (an answer can have several text parts between tool steps).
  const numbers = useMemo(() => {
    if (segments.length === 1) return [];
    const all = splitUiBlocks(message.content).flatMap((s) => (s.kind === 'md' ? [] : [s]));
    const used = new Set<number>();
    return segments.map((s) => {
      if (s.kind === 'md') return -1;
      const hit = all.find((b) => !used.has(b.index) && b.source === s.source && b.kind === s.kind);
      const n = hit ? hit.index : s.index;
      used.add(n);
      return n;
    });
  }, [segments, message.content]);
  if (segments.length === 1 && segments[0].kind === 'md') return <AnswerMarkdown text={text} pages={on.apps} streaming={streaming} sources={sources} files={files} notes={notes} />;
  return (
    <>
      {segments.map((s, i) => {
        const last = i === segments.length - 1;
        if (s.kind === 'md') return s.text.trim() ? <AnswerMarkdown key={i} text={s.text} pages={on.apps} streaming={streaming && last} sources={sources} files={files} notes={notes} /> : null;
        if ((s.kind === 'ui' && !on.ui) || (s.kind === 'app' && !on.apps)) return <AiMarkdown key={i} text={fenced(s.kind, s.source)} />;
        if (!s.complete) return <Forming key={i} kind={s.kind} />;
        return <BlockCard key={`${i}:${numbers[i]}`} message={message} kind={s.kind} block={numbers[i]} source={s.source} />;
      })}
    </>
  );
}

/** Markdown of an answer; with mini apps on, ```html blocks that are whole pages get "Als Mini-App öffnen". */
function AnswerMarkdown({ text, pages, ...rest }: { text: string; pages: boolean; streaming?: boolean; sources?: AiSource[]; files?: AiAttachment[]; notes?: AiSourceNote[] }) {
  const parts = useMemo(() => (pages ? splitHtmlPages(text) : null), [text, pages]);
  if (!parts || (parts.length === 1 && parts[0].kind === 'md')) return <AiMarkdown text={text} {...rest} />;
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'md' ? (
          p.text.trim() ? <AiMarkdown key={i} text={p.text} {...rest} streaming={rest.streaming && i === parts.length - 1} /> : null
        ) : (
          <HtmlPage key={`${i}:${p.source.length}`} source={p.source} />
        ),
      )}
    </>
  );
}

/** A ```html block as Markdown again (a fence longer than any backtick run inside). */
function htmlFence(source: string): string {
  const fence = '`'.repeat(Math.max(3, ...(source.match(/`+/g) ?? []).map((m) => m.length + 1)));
  return `${fence}html\n${source.replace(/\n+$/, '')}\n${fence}`;
}

/**
 * A ```html page of an answer (2.20): shown as code; only a click runs it as a mini app in the same sandbox as
 * ```vault-app blocks. It is not a block of the answer, so it keeps no state and cannot send results.
 */
function HtmlPage({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const [big, setBig] = useState(false);
  const [showCode, setShowCode] = useState(false);
  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setBig(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [big]);
  if (!open)
    return (
      <div className="iu-html-page">
        <AiMarkdown text={htmlFence(source)} />
        <div className="iu-html-offer">
          <button className="btn small" onClick={() => setOpen(true)}>
            <AppWindow size={14} />
            {t('Als Mini-App öffnen')}
          </button>
          <span className="iu-html-hint">{t('Läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten')}</span>
        </div>
      </div>
    );
  const title = appTitle(source);
  return (
    <>
      {big && <div className="iu-big-backdrop" onClick={() => setBig(false)} />}
      <div className={`iu-card ${big ? 'is-big' : ''}`} role={big ? 'dialog' : 'group'} aria-modal={big || undefined} aria-label={title}>
        <div className="iu-head">
          <AppWindow size={15} />
          <span className="iu-title">{title}</span>
          <span className="iu-badge">{t('Mini-App')}</span>
          <span className="grow" />
          <button className="icon-btn small" title={showCode ? t('Code ausblenden') : t('Code anzeigen')} aria-label={showCode ? t('Code ausblenden') : t('Code anzeigen')} aria-pressed={showCode} onClick={() => setShowCode(!showCode)}>
            <Code size={14} />
          </button>
          <button className="icon-btn small" title={big ? t('Vollbild beenden') : t('Vollbild')} aria-label={big ? t('Vollbild beenden') : t('Vollbild')} aria-pressed={big} onClick={() => setBig(!big)}>
            {big ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            className="icon-btn small"
            title={t('Mini-App schließen')}
            aria-label={t('Mini-App schließen')}
            onClick={() => {
              setBig(false);
              setOpen(false);
            }}
          >
            <X size={15} />
          </button>
        </div>
        <AppView html={source} big={big} onSend={() => toast(t('Diese Seite kann keine Ergebnisse an den Chat senden'), 'info')} />
        {showCode && <AiMarkdown text={htmlFence(source)} />}
        <div className="iu-foot">{t('Läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten')}</div>
      </div>
    </>
  );
}

/** A block still being written. */
function Forming({ kind }: { kind: 'ui' | 'app' }) {
  return (
    <div className="iu-card is-forming" aria-busy="true">
      <div className="iu-head">
        {kind === 'ui' ? <Sparkles size={15} /> : <AppWindow size={15} />}
        <span className="iu-title">{kind === 'ui' ? t('Ansicht wird aufgebaut …') : t('Mini-App wird geschrieben …')}</span>
      </div>
      <div className="iu-shimmer" />
      <div className="iu-shimmer short" />
    </div>
  );
}

/** The version of a block that shows (2.20 "Bearbeiten lassen"); the original otherwise. */
export function shownSource(message: AiMessageDTO, block: number, source: string): string {
  const v = message.extra.uiVersions?.[String(block)];
  return v?.sources[v.current] ?? source;
}

/** Title of a mini app: its <title>, else its first heading. */
function appTitle(html: string, fallback?: string): string {
  const m = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html) ?? /<h[12][^>]*>([^<]{1,200})<\/h[12]>/i.exec(html);
  return m?.[1].trim() || fallback?.trim() || t('Mini-App');
}

function BlockCard({ message, kind, block, source: original }: { message: AiMessageDTO; kind: 'ui' | 'app'; block: number; source: string }) {
  const stay = useContext(UiStayContext);
  const busy = useAi((s) => Object.values(s.streams).some((x) => x.chatId === s.chat?.id));
  const source = shownSource(message, block, original);
  const parsed = useMemo(() => (kind === 'ui' ? parseUiSpec(source) : null), [kind, source]);
  const [showCode, setShowCode] = useState(false);
  const [big, setBig] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [editing, setEditing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  // Someone else's chat (2.25, package B, R3-BV06): nothing goes back to it (values, results, edits, versions), and a
  // mini app starts only on a click – like in notes (S-73), its code is someone else's.
  const reader = useAi((s) => !!s.chat && chatAccess(s.chat) !== 'own' && s.chat.messages.some((m) => m.id === message.id));
  const [started, setStarted] = useState(false);
  // Fullscreen ends with Escape (also when the focus is not inside the card).
  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.context-menu') && setBig(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [big]);
  const spec: UiSpec | null = parsed?.ok ? parsed.spec : null;
  // A mini app without <title> or heading is named after its chat (better than "Mini-App" for the gallery).
  const chatTitle = useAi((s) => (s.chat?.messages.some((m) => m.id === message.id) ? s.chat.title : undefined));
  const title = kind === 'ui' ? (spec?.title ?? t('Ansicht')) : appTitle(source, chatTitle ?? undefined);
  const pinned = usePinned((s) => s.byOrigin[`${message.id}:${block}`]);
  useEffect(() => void loadPinned(), []);
  const saved = message.extra.uiState?.[String(block)];
  const running = message.status === 'streaming';
  // Another version builds the card anew (kept values whose variables still exist stay).
  const version = message.extra.uiVersions?.[String(block)]?.current ?? 0;
  const v = message.extra.uiVersions?.[String(block)];
  const versionsInfo = v ? { count: v.sources.length, current: v.current, asks: v.asks } : null;

  const send = (summary: string, values: unknown, own?: string) => {
    const head = own?.trim() || t('Eingaben aus „{title}“', { title });
    const content = `${head}\n\n${summary ? `${summary}\n\n` : ''}\`\`\`json\n${uiInputJson((values ?? null) as Record<string, UiValue>)}\n\`\`\``;
    sendUiInput(
      content,
      {
        title,
        summary: (own?.trim() ? `${own.trim()} · ` : '') + summary,
        messageId: message.id,
        block,
        kind,
      },
      stay,
    );
  };
  const ref: BlockRef = { message, kind, block, source, title, state: saved };
  const menu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu({ clientX: r.right, clientY: r.bottom + 4, align: 'end' }, [
      {
        label: t('Als Notiz speichern …'),
        icon: <FilePlus2 size={14} />,
        onClick: () => void saveBlockAsNote(ref),
      },
      {
        label: pinned ? t('Aus „Meine Apps“ entfernen') : t('In „Meine Apps“ anheften'),
        icon: pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onClick: () => void (pinned ? unpinBlock(ref) : pinBlock(ref)),
      },
      ...(running || reader
        ? []
        : [
            {
              label: t('Bearbeiten lassen …'),
              icon: <WandSparkles size={14} />,
              onClick: () => setEditing(true),
            },
          ]),
      {
        label: t('Als HTML exportieren'),
        icon: <FileCode2 size={14} />,
        onClick: () => void exportBlockHtml(ref),
      },
      // As a picture (2.20): views only – a mini app runs in an opaque sandbox frame that the page cannot draw.
      ...(kind === 'ui' && cardRef.current
        ? [
            { label: t('Als PNG speichern'), icon: <ImageDown size={14} />, onClick: () => cardRef.current && void saveCardPng(cardRef.current, title) },
            ...(hasChart(cardRef.current) ? [{ label: t('Als SVG speichern'), icon: <FileImage size={14} />, onClick: () => cardRef.current && void saveCardSvg(cardRef.current, title) }] : []),
            { label: t('Bild kopieren'), icon: <ClipboardCopy size={14} />, onClick: () => cardRef.current && copyCardImage(cardRef.current) },
          ]
        : []),
      'separator',
      {
        label: showCode ? t('Code ausblenden') : t('Code anzeigen'),
        icon: <Code size={14} />,
        onClick: () => setShowCode(!showCode),
      },
      {
        label: t('Code kopieren'),
        icon: <Copy size={14} />,
        onClick: () => void copyText(fenced(kind, source)).then((ok) => ok && toast(t('Kopiert'), 'success')),
      },
      'separator',
      {
        label: t('Zurücksetzen'),
        icon: <RotateCcw size={14} />,
        onClick: () => {
          saveUiState(message, block, null);
          setGeneration((g) => g + 1);
        },
      },
    ]);
  };

  if (kind === 'ui' && parsed && !parsed.ok)
    return (
      <div className="iu-card iu-broken" role="group" aria-label={t('Ansicht')}>
        <div className="iu-head">
          <TriangleAlert size={15} />
          <span className="iu-title">{t('Ansicht konnte nicht aufgebaut werden')}</span>
        </div>
        <div className="iu-broken-msg">{parsed.error}</div>
        <div className="iu-actions">
          {!running && (
            <button
              className="btn small primary"
              disabled={busy}
              onClick={() =>
                sendUiInput(
                  t('Die Ansicht (Block {n}) ließ sich nicht aufbauen: {error} Bitte gib den korrigierten ```vault-ui-Block aus.', { n: block + 1, error: parsed.error }),
                  {
                    title: t('Ansicht reparieren'),
                    summary: parsed.error,
                    messageId: message.id,
                    block,
                    kind,
                  },
                  stay,
                )
              }
            >
              {t('Reparieren lassen')} ↗
            </button>
          )}
          <button className="btn small ghost" onClick={() => setShowCode(!showCode)}>
            {showCode ? t('Code ausblenden') : t('Code anzeigen')}
          </button>
        </div>
        {showCode && <AiMarkdown text={fenced(kind, source)} />}
      </div>
    );

  return (
    <>
      {big && <div className="iu-big-backdrop" onClick={() => setBig(false)} />}
      <div
        className={`iu-card ${big ? 'is-big' : ''}`}
        role={big ? 'dialog' : 'group'}
        aria-modal={big || undefined}
        aria-label={title}
        data-block={block}
        ref={cardRef}
        onKeyDown={big ? (e) => e.key === 'Escape' && setBig(false) : undefined}
      >
        <div className="iu-head">
          {kind === 'app' ? <AppWindow size={15} /> : ((spec?.icon && ICONS[spec.icon]) ?? <Sparkles size={15} />)}
          <span className="iu-title">{title}</span>
          <span className="iu-badge">{kind === 'ui' ? tx('KI-App', 'Karte') : t('Mini-App')}</span>
          <span className="grow" />
          <button
            className="icon-btn small"
            title={big ? t('Vollbild beenden') : t('Vollbild')}
            aria-label={big ? t('Vollbild beenden') : t('Vollbild')}
            aria-pressed={big}
            onClick={() => setBig(!big)}
          >
            {big ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={menu}>
            <MoreHorizontal size={15} />
          </button>
        </div>
        <EditBar
          versions={reader ? null : versionsInfo}
          open={editing}
          onClose={() => setEditing(false)}
          onEdit={(ask) => editUiBlock(message, block, ask)}
          onVersion={(i) => setUiVersion(message, block, i)}
        />
        {spec ? (
          <UiView
            key={`${generation}:${version}`}
            spec={spec}
            saved={generation ? undefined : keptState(saved, spec)}
            onState={(st) => !reader && saveUiState(message, block, st)}
            onSend={busy || running || reader ? undefined : (p: UiSendPayload) => send(p.summary, p.values, p.message)}
            readOnly={false}
          />
        ) : reader && !started ? (
          <div className="iu-note-start">
            <p>{t('Mini-Apps aus Chats anderer starten nicht von selbst: Den Code hat die KI für jemand anderen geschrieben.')}</p>
            <button type="button" className="btn small primary" onClick={() => setStarted(true)}>
              <Play size={13} /> {t('Mini-App starten')}
            </button>
          </div>
        ) : reader ? (
          <AppView key={generation} html={source} saved={saved?.app} big={big} onSend={() => toast(t('Nur Ansicht: Forke den Chat, um Ergebnisse zu senden.'), 'info')} />
        ) : (
          <AppView
            key={generation}
            html={source}
            saved={generation ? undefined : saved?.app}
            big={big}
            ask={{ target: { messageId: message.id, block }, consent: message.extra.appAi?.[String(block)] ?? null }}
            onState={(st) => saveUiState(message, block, { app: st as never })}
            onSend={(data, text) => {
              if (busy || running) return toast(t('Warte, bis die Antwort fertig ist'), 'info');
              send(text, data);
            }}
          />
        )}
        {showCode && <AiMarkdown text={fenced(kind, source)} />}
        {kind === 'app' && <div className="iu-foot">{t('Läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten')}</div>}
      </div>
    </>
  );
}
