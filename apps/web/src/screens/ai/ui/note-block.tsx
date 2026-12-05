import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  BookOpen,
  Calculator,
  Calendar,
  ChartColumn,
  CircleCheck,
  ClipboardList,
  Clock,
  Code,
  FileQuestion,
  Heart,
  List,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Play,
  PiggyBank,
  Sparkles,
  Table,
  Target,
  TriangleAlert,
} from 'lucide-react';
import { fenced, parseUiSpec, t, tx, type UiSpec, type UiValue } from '@vault/shared';
import { toast } from '../../../lib/store';
import { UiView } from './UiView';
import { AppView } from './AppView';
import { useViewsOn } from './UiBlocks';
import { WorkspaceContext } from '../../../workspace/store';

/**
 * A ```vault-ui / ```vault-app block of a note (2.20, extra 1) – reading view and live preview. Views look like the
 * chat card; their state goes back into the block's JSON as "state" (`write`, debounced) – without `write` (viewer,
 * read-only, an embedded note) the card works but keeps nothing. Mini apps never start by themselves: any member of a
 * shared vault can put code into a note.
 */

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

/** How long inputs rest before their state is written into the note. */
export const NOTE_STATE_DELAY = 600;

/** Title of a mini app: its <title>, else its first heading. */
export function noteAppTitle(html: string): string {
  const m = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html) ?? /<h[12][^>]*>([^<]{1,200})<\/h[12]>/i.exec(html);
  return m?.[1].trim() || t('Mini-App');
}

export interface NoteBlockProps {
  kind: 'ui' | 'app';
  source: string;
  /** Keeps the state in the note; absent: nothing is written. */
  write?: (state: Record<string, UiValue>) => void;
  /** Live preview: puts the cursor into the block (its source shows). Else the code shows below the card. */
  onShowSource?: () => void;
  /** The note holding the block (`vault.ai.ask` checks it is readable and not protected); optional. */
  path?: string;
  /** A mini app's kept state (2.27: in a course, each reader's own; `write` keeps it). */
  saved?: unknown;
  /** A mini app as an exercise of a course (2.27): "Übung starten", the reader's state is kept. */
  exercise?: boolean;
}

export function NoteBlock(props: NoteBlockProps) {
  const on = useViewsOn();
  // Views switched off (admin or the user's setting): the block stays code.
  if ((props.kind === 'ui' && !on.ui) || (props.kind === 'app' && !on.apps)) return <BlockCode kind={props.kind} source={props.source} />;
  return props.kind === 'ui' ? <NoteView {...props} /> : <NoteApp {...props} />;
}

function BlockCode({ kind, source }: { kind: 'ui' | 'app'; source: string }) {
  return (
    <pre className="iu-note-code">
      <code>{fenced(kind, source)}</code>
    </pre>
  );
}

function SourceButton({ show, onShowSource, onToggle }: { show: boolean; onShowSource?: () => void; onToggle: () => void }) {
  const label = onShowSource ? t('Quelltext') : show ? t('Code ausblenden') : t('Code anzeigen');
  return (
    <button type="button" className="btn small ghost iu-note-src" title={label} aria-label={label} aria-pressed={onShowSource ? undefined : show} onClick={onShowSource ?? onToggle}>
      <Code size={13} /> {t('Quelltext')}
    </button>
  );
}

/** The JSON of a state as compared with what the note holds. */
const stateKey = (s: Record<string, unknown>) => JSON.stringify(s);

function NoteView({ source, write, onShowSource }: NoteBlockProps) {
  const parsed = useMemo(() => parseUiSpec(source), [source]);
  const [showCode, setShowCode] = useState(false);
  const spec: UiSpec | null = parsed.ok ? parsed.spec : null;
  const inNote = spec ? stateKey(spec.state) : '';
  // The view is built anew when its structure changes or someone else changed the state in the note.
  const structure = useMemo(() => (spec ? JSON.stringify({ ...spec, state: Object.keys(spec.state) }) : ''), [spec]);
  const [generation, setGeneration] = useState(0);
  const local = useRef(inNote);
  const written = useRef(inNote);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Record<string, UiValue> | null>(null);
  const writeRef = useRef(write);
  writeRef.current = write;

  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const st = pending.current;
    pending.current = null;
    if (!st || !writeRef.current) return;
    written.current = stateKey(st);
    writeRef.current(st);
  };
  // A pending state is written when the card goes (mode switch, note closed).
  useEffect(() => flush, []);

  useEffect(() => {
    if (inNote === local.current || inNote === written.current) return;
    // Changed elsewhere (a collaborator, undo, an edit of the source): the note wins over unsaved local input.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    local.current = written.current = inNote;
    setGeneration((g) => g + 1);
  }, [inNote]);

  if (!parsed.ok)
    return (
      <div className="iu-card iu-broken iu-note" role="group" aria-label={t('Ansicht')}>
        <div className="iu-head">
          <TriangleAlert size={15} />
          <span className="iu-title">{t('Ansicht konnte nicht aufgebaut werden')}</span>
          <span className="grow" />
          {onShowSource && <SourceButton show onShowSource={onShowSource} onToggle={() => {}} />}
        </div>
        <div className="iu-broken-msg">{parsed.error}</div>
        <BlockCode kind="ui" source={source} />
      </div>
    );

  const title = spec!.title ?? t('Ansicht');
  return (
    <div className="iu-card iu-note" role="group" aria-label={title}>
      <div className="iu-head">
        {(spec!.icon && ICONS[spec!.icon]) ?? <Sparkles size={15} />}
        <span className="iu-title">{title}</span>
        <span className="iu-badge">{tx('KI-App', 'Karte')}</span>
        <span className="grow" />
        <SourceButton show={showCode} onShowSource={onShowSource} onToggle={() => setShowCode(!showCode)} />
      </div>
      <UiView
        key={`${generation}:${structure}`}
        spec={spec!}
        onState={(st) => {
          local.current = stateKey(st);
          if (!writeRef.current) return;
          pending.current = st;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(flush, NOTE_STATE_DELAY);
        }}
        onSend={() => toast(t('Aus einer Notiz geht nichts an die KI'), 'info')}
        readOnly={false}
      />
      {showCode && <BlockCode kind="ui" source={source} />}
      {!write && <div className="iu-foot">{t('Nur ansehen: Eingaben werden nicht in der Notiz gespeichert')}</div>}
    </div>
  );
}

function NoteApp({ source, onShowSource, path, saved, write, exercise }: NoteBlockProps) {
  const [running, setRunning] = useState(false);
  // `vault.ai.ask` (2.20): the vault of the note; the consent lasts only for this session (any member writes code here).
  const vaultId = useContext(WorkspaceContext)?.getState().vault.id;
  const ask = useMemo(() => (vaultId ? { target: { vaultId, source, ...(path ? { path } : {}) }, sessionOnly: true } : undefined), [vaultId, source, path]);
  const [big, setBig] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [title, setTitle] = useState(() => noteAppTitle(source));
  useEffect(() => setTitle(noteAppTitle(source)), [source]);
  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setBig(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [big]);
  return (
    <>
      {big && <div className="iu-big-backdrop" onClick={() => setBig(false)} />}
      <div className={`iu-card iu-note ${big ? 'is-big' : ''}`} role={big ? 'dialog' : 'group'} aria-modal={big || undefined} aria-label={title}>
        <div className="iu-head">
          <AppWindow size={15} />
          <span className="iu-title">{title}</span>
          <span className="iu-badge">{t('Mini-App')}</span>
          <span className="grow" />
          {running && (
            <button
              type="button"
              className="icon-btn small"
              title={big ? t('Vollbild beenden') : t('Vollbild')}
              aria-label={big ? t('Vollbild beenden') : t('Vollbild')}
              aria-pressed={big}
              onClick={() => setBig(!big)}
            >
              {big ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          )}
          <SourceButton show={showCode} onShowSource={onShowSource} onToggle={() => setShowCode(!showCode)} />
        </div>
        {running ? (
          <AppView
            html={source}
            big={big}
            ask={ask}
            saved={exercise ? saved : undefined}
            onState={exercise && write ? (st) => write((st ?? {}) as Record<string, UiValue>) : undefined}
            onTitle={setTitle}
            onSend={() => toast(t('Aus einer Notiz geht nichts an die KI'), 'info')}
          />
        ) : (
          <div className="iu-note-start">
            <p>{exercise ? t('Eine Übung zum Ausprobieren. Sie läuft abgeschottet im Browser; dein Stand bleibt in diesem Kurs.') : t('Mini-Apps in Notizen starten nicht von selbst: Jedes Mitglied des Vaults kann Code hineinschreiben.')}</p>
            <button type="button" className={`btn primary ${exercise ? '' : 'small'}`} onClick={() => setRunning(true)}>
              <Play size={13} /> {exercise ? t('Übung starten') : t('Mini-App starten')}
            </button>
          </div>
        )}
        {showCode && <BlockCode kind="app" source={source} />}
        <div className="iu-foot">
          {running ? t('Läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten') + ' · ' : ''}
          {exercise ? t('Dein Stand wird in diesem Kurs gespeichert.') : t('Der Zustand von Mini-Apps wird in Notizen nicht gespeichert.')}
        </div>
      </div>
    </>
  );
}
