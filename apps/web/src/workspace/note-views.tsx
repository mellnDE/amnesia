import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type * as Y from 'yjs';
import type { ViewBlock, ViewBlockControl, ViewMount } from '@vault/editor';
import { courseBlockKey, type UiValue } from '@vault/shared';
import { NoteBlock } from '../screens/ai/ui/note-block';
import { WorkspaceContext, type WorkspaceStore } from './store';
import { writeViewState } from './note-view-state';
import { CourseReaderContext, useCourseProgress } from '../screens/course/course-progress';
import { ExerciseHost } from '../screens/ai/ui/UiExercise';
import { withReaderState } from '../screens/course/course-model';

/**
 * ```vault-ui / ```vault-app blocks of a note as cards (2.20, extra 1): live preview (`mountViewBlock`, a widget of
 * `blockWidgets`) and reading view (`useNoteViews`). The state goes into the Y.Text of the note – collaborators and the
 * open editor follow, the server saves it like typing.
 */

/** Live preview: the card of a view block in a CodeMirror widget; `update` keeps the card (and its state). */
export function mountViewBlock(store: WorkspaceStore, dom: HTMLElement, block: ViewBlock, control: ViewBlockControl, opts: { text: Y.Text; writable: () => boolean; path?: () => string | null }): ViewMount {
  const root = createRoot(dom);
  let current = block;
  const render = () =>
    root.render(
      <WorkspaceContext.Provider value={store}>
        <NoteBlock
          kind={current.kind}
          source={current.source}
          write={opts.writable() ? (st) => opts.writable() && writeViewState(opts.text, current.line, st) : undefined}
          onShowSource={control.showSource}
          path={opts.path?.() ?? undefined}
        />
      </WorkspaceContext.Provider>,
    );
  render();
  return {
    update: (b) => {
      current = b;
      render();
    },
    // Unmounting synchronously while CodeMirror updates the DOM (inside a React render) warns – defer it.
    destroy: () => setTimeout(() => root.unmount(), 0),
  };
}

interface Found {
  key: string;
  kind: 'ui' | 'app';
  source: string;
  /** Line of the opening fence; null: nothing is written (embedded note, a block in a quote). */
  line: number | null;
  /** Number among the note's own blocks (not those of embedded notes): the course view keeps state by it (2.26). */
  index: number | null;
  host: HTMLElement;
}

/**
 * Reading view: every view block under `root` becomes its card. The cards live in hosts of their own that move into
 * the new HTML after each render – the state write-back re-renders the note, the card (focus, a slider being dragged)
 * stays.
 */
export function useNoteViews(root: RefObject<HTMLElement | null>, html: string, text: Y.Text, canWrite: boolean, path?: string) {
  const hosts = useRef(new Map<string, HTMLElement>());
  const [found, setFound] = useState<Found[]>([]);
  // The course view (2.26, T5): quizzes and cards keep the reader's own state, never the note's.
  const course = useContext(CourseReaderContext);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const out: Found[] = [];
    let n = 0;
    let own = 0;
    for (const code of el.querySelectorAll<HTMLElement>('pre > code.language-vault-ui, pre > code.language-vault-app')) {
      const pre = code.parentElement!;
      const kind = code.classList.contains('language-vault-ui') ? 'ui' : 'app';
      const embedded = !!code.closest('.embed-note');
      const key = `${embedded ? 'e' : 'n'}:${kind}:${n++}`;
      let host = hosts.current.get(key);
      if (!host) {
        host = document.createElement('div');
        host.className = 'note-view-host';
        hosts.current.set(key, host);
      }
      const line = code.dataset.line ?? pre.dataset.line;
      // Keeps the source line (switching between reading and editing keeps the place).
      if (line) host.dataset.line = line;
      else delete host.dataset.line;
      pre.replaceWith(host);
      out.push({ key, kind, source: (code.textContent ?? '').replace(/\n$/, ''), line: embedded || !line ? null : Number(line), index: embedded ? null : own++, host });
    }
    for (const key of [...hosts.current.keys()]) if (!out.some((f) => f.key === key)) hosts.current.delete(key);
    setFound((prev) => (!out.length && !prev.length ? prev : out));
  }, [root, html]);
  return found.map((f) => {
    // The note's path lets the server check the note itself for vault.ai.ask (not for blocks of embedded notes).
    if (course && path && f.index !== null) {
      // 2.27: kept by the block's content (a number moved when blocks above changed); 2.26 numbers are still read.
      const block = courseBlockKey(f.kind, f.source);
      const state = course.stateOf(path, block) ?? (f.kind === 'ui' ? course.stateOf(path, String(f.index)) : undefined);
      if (f.kind === 'app')
        return createPortal(<NoteBlock kind="app" source={f.source} path={path} saved={state?.app} write={(st) => course.save(path, block, { app: st as unknown as Record<string, unknown> })} exercise />, f.host, f.key);
      // 2.29 (L-4): a code exercise in the block checks against the lesson's tests (vault, lesson, block).
      const vaultId = useCourseProgress.getState().vaultId;
      const view = <NoteBlock kind={f.kind} source={withReaderState(f.source, state)} path={path} write={(st) => course.save(path, block, st)} />;
      return createPortal(vaultId ? <ExerciseHost.Provider value={{ vaultId, path, block }}>{view}</ExerciseHost.Provider> : view, f.host, f.key);
    }
    return createPortal(<NoteBlock kind={f.kind} source={f.source} path={f.key.startsWith('n:') ? path : undefined} write={canWrite && f.line !== null ? (st) => writeViewState(text, f.line!, st) : undefined} />, f.host, f.key);
  });
}
