import { useEffect, useSyncExternalStore } from 'react';
import { ChevronDown, Square, Volume2 } from 'lucide-react';
import { readAloudChunks, t, type AiClientConfig } from '@vault/shared';
import { api } from '../../lib/connection';
import { settingsNow, updateSettings } from '../../lib/settings';
import { toast } from '../../lib/store';
import { aiAvailable } from '../../lib/ai';
import { openMenu, type MenuEntry } from '../../components/ui';
import { readProtected } from '../../workspace/ai-panel';
import { editorViews } from '../../workspace/editors';
import type { WorkspaceStore } from '../../workspace/store';
import { useAi } from './store';
import { voiceLabel } from './AiSettings';

/**
 * Reading aloud (2.19, K8): answers (and notes, from the note menu) are spoken with the voice of the live mode –
 * Piper/sherpa-onnx on the server or a speech service like Qwen3-TTS – piece by piece (the next one is made while the
 * current one plays), else with the browser's voice. Markdown, emojis and links are not read (`readAloudChunks`,
 * like the live mode). One thing is read at a time; the button stops it.
 */

const canBrowser = typeof window !== 'undefined' && 'speechSynthesis' in window;

let speaking: string | null = null;
let stopCurrent: (() => void) | null = null;
const listeners = new Set<() => void>();
const setSpeaking = (id: string | null) => {
  speaking = id;
  listeners.forEach((l) => l());
};

/** What is being read now (the id given to `readAloud`), re-rendering when it changes. */
export const useSpeaking = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => speaking,
  );

/** Stops what is being read. */
export function stopReading() {
  stopCurrent?.();
  stopCurrent = null;
  setSpeaking(null);
}

/** The AI config (voices of the live mode): the chat's if loaded, else asked once. */
let configAsk: Promise<AiClientConfig | null> | null = null;
async function aiConfig(): Promise<AiClientConfig | null> {
  const loaded = useAi.getState().config;
  if (loaded) return loaded;
  configAsk ??= api.aiConfig().catch(() => {
    configAsk = null;
    return null;
  });
  return configAsk;
}

/** Whether the live mode's voice reads: chosen in the settings and set up by the admin. */
export async function liveVoiceReady(): Promise<boolean> {
  if (settingsNow().ai.readAloud === 'browser' || !aiAvailable()) return false;
  return !!(await aiConfig())?.live;
}

/** Plays one piece; resolves when it ended (or was stopped). One audio element for all pieces (iOS unlocks it once). */
function play(audio: HTMLAudioElement, blob: Blob, rate: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const url = URL.createObjectURL(blob);
    let guard: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(guard);
      audio.onended = audio.onerror = audio.onloadedmetadata = null;
      signal.removeEventListener('abort', onAbort);
      URL.revokeObjectURL(url);
      resolve();
    };
    const onAbort = () => {
      audio.pause();
      done();
    };
    signal.addEventListener('abort', onAbort);
    audio.onended = audio.onerror = done;
    // A piece that never ends (a page in the background plays nothing) does not keep the reader waiting forever.
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration)) guard = setTimeout(done, (audio.duration / rate) * 1000 + 8000);
    };
    audio.src = url;
    audio.preservesPitch = true;
    audio.playbackRate = rate;
    audio.play().catch(done);
  });
}

/** The browser's voice, piece by piece (long utterances break off in some browsers). */
function speakBrowser(pieces: string[], rate: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (!canBrowser || !pieces.length || signal.aborted) return resolve();
    speechSynthesis.cancel();
    const lang = document.documentElement.lang || navigator.language;
    signal.addEventListener('abort', () => {
      speechSynthesis.cancel();
      resolve();
    });
    pieces.forEach((text, i) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      u.rate = rate;
      if (i === pieces.length - 1) u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
    });
  });
}

/**
 * Reads Markdown aloud under `id` (stops whatever was read). `browserOnly`: the text must not leave the device
 * (a protected note) – the browser's voice reads it.
 */
export async function readAloud(id: string, markdown: string, opts: { browserOnly?: boolean } = {}): Promise<void> {
  stopReading();
  const pieces = readAloudChunks(markdown);
  if (!pieces.length) return;
  const ctrl = new AbortController();
  // Made right away (inside the click): iOS lets this element play later pieces too.
  const audio = typeof Audio !== 'undefined' ? new Audio() : null;
  stopCurrent = () => ctrl.abort();
  setSpeaking(id);
  const { readAloudRate: rate, liveVoice } = settingsNow().ai;
  try {
    if (!opts.browserOnly && audio && (await liveVoiceReady())) {
      const fetchPiece = (i: number) => {
        const p = api.aiSpeak(pieces[i], liveVoice || undefined, ctrl.signal);
        p.catch(() => {});
        return p;
      };
      let next = fetchPiece(0);
      for (let i = 0; i < pieces.length && !ctrl.signal.aborted; i++) {
        let blob: Blob;
        try {
          blob = await next;
        } catch (e) {
          if (ctrl.signal.aborted) return;
          // The speech output is not there (switched off, server down): the browser's voice reads the rest.
          if (!canBrowser) throw e;
          toast(t('Die Live-Stimme ist nicht erreichbar – die Browser-Stimme liest weiter.'), 'info');
          await speakBrowser(pieces.slice(i), rate, ctrl.signal);
          return;
        }
        // The next piece is made while this one plays.
        if (i + 1 < pieces.length) next = fetchPiece(i + 1);
        await play(audio, blob, rate, ctrl.signal);
      }
      return;
    }
    await speakBrowser(pieces, rate, ctrl.signal);
  } catch (e) {
    if (!ctrl.signal.aborted) toast(t((e as Error).message), 'error');
  } finally {
    if (speaking === id && !ctrl.signal.aborted) {
      stopCurrent = null;
      setSpeaking(null);
    }
  }
}

/** The menu of voices beside the button: the live mode's voices and the browser's. */
async function voiceMenu(e: React.MouseEvent) {
  // Where the menu opens (a click by keyboard has no position: below the focused button).
  const at = { clientX: e.clientX, clientY: e.clientY };
  const config = await aiConfig();
  const ai = settingsNow().ai;
  const voices = config?.live?.voices ?? [];
  const live = ai.readAloud === 'live' && !!config?.live;
  const current = voices.includes(ai.liveVoice) ? ai.liveVoice : voices[0];
  const entries: MenuEntry[] = [
    ...voices.map((v) => ({ label: voiceLabel(v), checked: live && v === current, onClick: () => updateSettings({ ai: { readAloud: 'live', liveVoice: v } }) })),
    ...(voices.length ? ['separator' as const] : []),
    { label: t('Browser-Stimme'), checked: !live, disabled: !canBrowser, onClick: () => updateSettings({ ai: { readAloud: 'browser' } }) },
  ];
  openMenu(at, entries);
}

/** The "Vorlesen" button under an answer (with the voice menu while the live mode is set up). */
export function ReadAloud({ id, text }: { id: string; text: string }) {
  const current = useSpeaking();
  const active = current === id;
  const live = useAi((s) => !!s.config?.live);
  // Gone (another chat, deleted): it stops.
  useEffect(
    () => () => {
      if (speaking === id) stopReading();
    },
    [id],
  );
  if (!canBrowser && !live) return null;
  return (
    <>
      <button
        className={`icon-btn small ${active ? 'active' : ''}`}
        title={active ? t('Vorlesen stoppen') : t('Vorlesen')}
        aria-label={active ? t('Vorlesen stoppen') : t('Vorlesen')}
        aria-pressed={active}
        onClick={() => (active ? stopReading() : void readAloud(id, text))}
      >
        {active ? <Square size={12} fill="currentColor" /> : <Volume2 size={14} />}
      </button>
      {active && (
        <span className="ai-read-wave" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      )}
      {live && (
        <button className="icon-btn small ai-read-voice" title={t('Stimme wählen')} aria-label={t('Stimme wählen')} aria-haspopup="menu" onClick={(e) => void voiceMenu(e)}>
          <ChevronDown size={14} />
        </button>
      )}
    </>
  );
}

/**
 * "Notiz vorlesen" / "Vorlesen stoppen" in the note menu: the note's text (live when open). A read-protected note
 * is read by the browser's voice only (its text never leaves the device).
 */
export function readNoteAloudMenu(store: WorkspaceStore, path: string): MenuEntry[] {
  if (speaking === noteReadId(store, path)) return [{ label: t('Vorlesen stoppen'), icon: <Square size={13} />, onClick: stopReading }];
  if (!canBrowser && !aiAvailable()) return [];
  return [{ label: t('Notiz vorlesen'), icon: <Volume2 size={15} />, onClick: () => void readNoteAloud(store, path) }];
}

const noteReadId = (store: WorkspaceStore, path: string) => `note:${store.getState().vault.id}:${path}`;

/** Reads a note aloud, or stops it when it is being read (command palette). */
export async function readNoteAloud(store: WorkspaceStore, path: string) {
  const id = noteReadId(store, path);
  if (speaking === id) return stopReading();
  const s = store.getState();
  let text = editorViews.get(path)?.state.doc.toString();
  try {
    text ??= await api.readText(s.vault.id, path);
  } catch (e) {
    return void toast(t((e as Error).message), 'error');
  }
  if (!text.trim()) return void toast(t('Die Notiz ist leer.'), 'info');
  await readAloud(id, text, { browserOnly: readProtected(s, path) });
}
