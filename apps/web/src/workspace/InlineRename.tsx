import { useEffect, useId, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { isMarkdown, t } from '@vault/shared';
import { dismissRenameHint, useWorkspace, useWorkspaceStore } from './store';
import { usePathLock } from './Protection';
import { requestBodyFocus, takeTitleEdit } from './title-focus';
import { displayName, editableName, entryKind, RenameFlow, renameFailedHint, renameKey } from './tree-rename';
import { isViewPath, viewTitle } from './view-tabs';
export { requestTitleEdit } from './title-focus';

/**
 * File title that turns into a text field on click (like Obsidian's inline title).
 * Enter or leaving the field renames, Escape cancels. Read-only for viewers and locked files.
 * `activateOn="dblclick"` is for places where a single click already does something (tabs);
 * `editing`/`onEditingChange` let the parent start editing (e.g. from a context menu or the file tree).
 * The extension is protected like in Obsidian: the field shows names without it, a rename keeps it.
 * A failed rename (name taken, invalid characters) shows a hint; after Enter the field stays open, after leaving it
 * the old name comes back. `onClose` tells how the field closed and the path afterwards (the file tree refocuses its row).
 */
export function InlineRename({
  path,
  className,
  activateOn = 'click',
  interactive = true,
  editing: controlled,
  onEditingChange,
  onClose,
}: {
  path: string;
  className?: string;
  activateOn?: 'click' | 'dblclick';
  /** False inside `role="tab"` so a tab never contains nested interactive `role="button"`/`tabIndex={0}` (R7-N08). */
  interactive?: boolean;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onClose?: (closed: { how: 'enter' | 'escape' | 'blur'; from: string; to: string }) => void;
}) {
  const store = useWorkspaceStore();
  const canWrite = useWorkspace((s) => s.perms.write);
  const lock = usePathLock(path);
  const type = useWorkspace((s) => s.entries.get(path)?.type);
  const kind = entryKind(path, type);
  const title = editableName(path, kind);
  // A view tab (2.19, task overview) has a title, no name to change.
  const label = isViewPath(path) ? viewTitle(path) : displayName(path, kind);
  const editable = canWrite && !lock.write && !isViewPath(path);
  const [localEditing, setLocalEditing] = useState(false);
  const editing = (controlled ?? localEditing) && editable;
  const setEditing = (v: boolean) => (onEditingChange ? onEditingChange(v) : setLocalEditing(v));
  const [value, setValue] = useState(title);
  // Why the last Enter failed, while the field stays open (aria-invalid + description; cleared by typing).
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  useEffect(() => {
    // Notes: the inline title; other files (a new base): the title in the view header, like Obsidian.
    const target = isMarkdown(path) ? className?.includes('inline-title') : className === 'current';
    if (!target || controlled !== undefined) return;
    if (takeTitleEdit(path)) setLocalEditing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  const inputRef = useRef<HTMLInputElement>(null);
  const flow = useRef<RenameFlow | null>(null);
  const latestPath = useRef(path);
  latestPath.current = path;
  flow.current ??= new RenameFlow((name) => store.getState().renameTo(latestPath.current, name));

  useEffect(() => {
    if (!editing) setValue(title);
  }, [title, editing]);

  // Write access or the unlock went away while editing: the parent's editing state ends too (no field popping up later).
  useEffect(() => {
    if (controlled && !editable) onEditingChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlled, editable]);

  useEffect(() => {
    if (!editing) return;
    flow.current!.start();
    // A hint left from an edit that was ended from outside (write access gone) must not flash up again.
    setError(null);
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    // The field holds the name only (extensions are protected), so all of it is selected.
    el.setSelectionRange(0, value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  async function commit(how: 'enter' | 'blur'): Promise<string | null> {
    const r = await flow.current!.commit(value, how, () => !!inputRef.current && document.activeElement === inputRef.current);
    if (r.state === 'open') setError(renameFailedHint(path, value, kind, store.getState().entries.keys()));
    if (r.state === 'open' || r.state === 'skipped') return null;
    setError(null);
    // Failed after leaving the field: the old name again (the hint was shown by renameTo and stays, it says why).
    if (r.state === 'reverted') setValue(title);
    // Renamed (or left unchanged): a hint from an earlier try is no longer true (Q-95).
    else dismissRenameHint();
    setEditing(false);
    const to = r.state === 'closed' ? r.to : path;
    onClose?.({ how, from: path, to });
    return r.state === 'closed' ? r.to : null;
  }

  /** Tab or Enter in a note's inline title: rename, then on into the text. */
  async function toBody() {
    const host = inputRef.current?.closest('.cm-editor') as HTMLElement | null;
    const to = await commit('enter');
    // Failed: stay in the title so the name can be fixed.
    if (!to) return;
    // A rename keeps the editor (Q-103); only another file type gets a new one, which takes the focus when it mounts.
    if (to !== path && !(host?.isConnected && EditorView.findFromDOM(host))) return requestBodyFocus(to);
    const view = host && EditorView.findFromDOM(host);
    if (!view) return;
    view.focus();
    view.dispatch({ selection: { anchor: 0 } });
  }
  const inEditor = isMarkdown(path) && !!className?.includes('inline-title');

  if (!editing) {
    const start = () => {
      if (!editable) return;
      setEditing(true);
    };
    return (
      <span
        className={`${className ?? ''} ${editable ? 'inline-rename' : ''}`}
        title={editable ? (activateOn === 'click' ? t('Klicken zum Umbenennen') : t('Doppelklick zum Umbenennen')) : undefined}
        role={editable && interactive ? 'button' : undefined}
        tabIndex={editable && interactive ? 0 : undefined}
        onClick={activateOn === 'click' ? start : undefined}
        onDoubleClick={activateOn === 'dblclick' ? start : undefined}
        onKeyDown={
          editable && interactive
            ? (e) => {
                if (e.key === 'Enter' || e.key === 'F2') {
                  e.preventDefault();
                  setEditing(true);
                }
              }
            : undefined
        }
      >
        {label}
      </span>
    );
  }
  return (
    <>
      <input
        ref={inputRef}
        className={`inline-rename-input ${className ?? ''}`}
        value={value}
        aria-label={t('Neuer Name')}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        size={Math.max(4, value.length + 1)}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onBlur={() => void commit('blur')}
        onKeyDown={(e) => {
          e.stopPropagation();
          const action = renameKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing }, inEditor);
          if (action) e.preventDefault();
          if (action === 'to-body') void toBody();
          else if (action === 'commit') void commit('enter');
          else if (action === 'cancel') {
            flow.current!.cancel();
            setValue(title);
            setError(null);
            // Escape gives up the rename: its hint goes with the field (Q-95).
            dismissRenameHint();
            setEditing(false);
            onClose?.({ how: 'escape', from: path, to: path });
          }
        }}
      />
      {error && (
        <span id={errorId} className="sr-only">
          {error}
        </span>
      )}
    </>
  );
}
