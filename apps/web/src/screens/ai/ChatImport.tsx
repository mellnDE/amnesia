// 2.19 (K10): importing chats from a ChatGPT / Claude.ai export, and the tags of a chat.
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Loader2, X } from 'lucide-react';
import { create } from 'zustand';
import { AI_CHAT_TAGS_MAX, importKey, normalizeChatTag, t, tn, type AiChatSummary, type AiImportJob, type AiImportPreview } from '@vault/shared';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';
import { formatBytes } from '../../lib/util';
import { Modal } from '../../components/ui';
import { Toggle } from '../../components/settings-ui';
import { reloadChats, updateChat, useAi } from './store';
import { hitDate, importSelection, tagCounts, tagSuggestions } from './sidebar-list';

/* ---------------- import ---------------- */

interface ImportState {
  /** The dialog is open (from the chat column; the settings open their own). */
  open: boolean;
  /** The running or last import (it goes on when the dialog is closed). */
  job: AiImportJob | null;
}
const useImport = create<ImportState>(() => ({ open: false, job: null }));

export const openImportDialog = () => useImport.setState({ open: true });

/** The import dialog of the chat column (mounted with the other dialogs of Ask AI). */
export function ImportDialogHost() {
  const open = useImport((s) => s.open);
  return open ? <ImportChatsDialog onClose={() => useImport.setState({ open: false })} /> : null;
}

let watching: string | null = null;
/** Follows an import until it ends (also with the dialog closed): progress in the store, then the list and a toast. */
async function watchJob(id: string) {
  if (watching === id) return;
  watching = id;
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 700));
      const job = await api.aiImportJob(id);
      useImport.setState({ job });
      if (job.status !== 'running') {
        if (job.status === 'error') toast(t(job.error ?? 'Der Import ist fehlgeschlagen'), 'error', 8000);
        else toast(importSummary(job), job.failed ? 'info' : 'success', 6000);
        void reloadChats();
        return;
      }
    }
  } catch (e) {
    toastError(e);
  } finally {
    if (watching === id) watching = null;
  }
}

function importSummary(job: AiImportJob): string {
  const parts = [tn(job.imported, '1 Chat importiert', '{n} Chats importiert')];
  if (job.skipped) parts.push(tn(job.skipped, '1 übersprungen', '{n} übersprungen'));
  if (job.failed) parts.push(tn(job.failed, '1 fehlgeschlagen', '{n} fehlgeschlagen'));
  return parts.join(' · ');
}

/**
 * The folder of an import: a folder of that name in either language is taken (made in German, imported again in
 * English: no second folder, B-14 of 2.19.1); a new one is named in the interface language.
 */
export function importFolder(folders: readonly { id: string; name: string }[], claudeOnly: boolean): { name: string; existing: { id: string; name: string } | undefined } {
  const key = claudeOnly ? 'Importiert aus Claude' : 'Importiert aus ChatGPT';
  // Both names fixed here: the English dictionary is only loaded for an English interface (R3-P06).
  const english = claudeOnly ? 'Imported from Claude' : 'Imported from ChatGPT';
  const names = new Set([key, english, t(key)].map((n) => n.toLowerCase()));
  return { name: t(key), existing: folders.find((f) => names.has(f.name.toLowerCase())) };
}

const NEW_FOLDER = '__new__';
const NO_FOLDER = '';

/**
 * Upload of the export (ZIP with conversations.json, or the file itself), preview with a choice of chats, target
 * folder and tag, then the import in the background with its progress (variant of the preview K10).
 */
export function ImportChatsDialog({ onClose }: { onClose: () => void }) {
  const job = useImport((s) => s.job);
  const folders = useAi((s) => s.folders);
  const [preview, setPreview] = useState<AiImportPreview | null>(null);
  const [reading, setReading] = useState<{ name: string; size: number } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [folder, setFolder] = useState(NEW_FOLDER);
  const [tag, setTag] = useState(true);
  const [starting, setStarting] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const running = job?.status === 'running';
  const finished = !!job && job.status !== 'running' && !preview;

  const claudeOnly = preview?.sources.length === 1 && preview.sources[0] === 'claude';
  const { name: folderName, existing } = importFolder(folders, claudeOnly);
  const importable = useMemo(() => preview?.chats.filter((c) => !c.duplicate && !c.expired) ?? [], [preview]);

  const read = async (file: File) => {
    if (running) return;
    setReading({ name: file.name, size: file.size });
    setPreview(null);
    try {
      const p = await api.aiImportPreview(file.name, file);
      setPreview(p);
      setChosen(new Set(p.chats.filter((c) => !c.duplicate && !c.expired).map(importKey)));
      useImport.setState({ job: null });
    } catch (e) {
      toastError(e);
    } finally {
      setReading(null);
    }
  };

  const close = () => {
    // A preview not imported: its upload goes right away (not only after the server's timeout).
    if (preview) void api.aiImportDiscard().catch(() => {});
    onClose();
  };

  const start = async () => {
    if (!preview || !chosen.size) return;
    setStarting(true);
    try {
      const target = folder === NEW_FOLDER ? (existing ? { id: existing.id } : { name: folderName }) : folder === NO_FOLDER ? null : { id: folder };
      const j = await api.aiImportStart({ token: preview.token, ids: [...chosen], folder: target, tag, attachmentLabel: t('Anhang nicht importiert') });
      useImport.setState({ job: j });
      setPreview(null);
      void watchJob(j.id);
    } catch (e) {
      toastError(e);
    } finally {
      setStarting(false);
    }
  };

  const years = useMemo(() => {
    if (!preview?.chats.length) return '';
    const ys = preview.chats.map((c) => c.createdAt.slice(0, 4)).sort();
    return ys[0] === ys.at(-1) ? ys[0] : `${ys[0]}–${ys.at(-1)}`;
  }, [preview]);
  const attachments = preview?.chats.reduce((n, c) => n + c.attachments, 0) ?? 0;
  const all = importable.length > 0 && importable.every((c) => chosen.has(importKey(c)));

  const footer = running ? (
    <button className="btn" onClick={onClose}>
      {t('Im Hintergrund weiter')}
    </button>
  ) : finished ? (
    <button className="btn primary" onClick={() => (useImport.setState({ job: null }), onClose())}>
      {t('Fertig')}
    </button>
  ) : (
    <>
      <button className="btn" onClick={close}>
        {t('Abbrechen')}
      </button>
      <button className="btn primary" disabled={!preview || !chosen.size || starting} onClick={() => void start()}>
        {chosen.size ? tn(chosen.size, '1 Chat importieren', '{n} Chats importieren') : t('Importieren')}
      </button>
    </>
  );

  return (
    <Modal title={t('Chats importieren')} onClose={running || finished ? onClose : close} footer={footer} className="ai-import-dialog">
      <div className="modal-body">
        {running || finished ? (
          <div className="ai-import-progress" role="status" aria-live="polite">
            {running ? (
              <>
                <progress max={job!.total || 1} value={job!.done} aria-label={t('Fortschritt')} />
                <span>{t('{done} von {total} Chats', { done: job!.done, total: job!.total })}</span>
                <span className="faint-s">{t('Du kannst den Dialog schließen, der Import läuft weiter.')}</span>
              </>
            ) : job!.status === 'error' ? (
              <span>{t(job!.error ?? 'Der Import ist fehlgeschlagen')}</span>
            ) : (
              <span>{importSummary(job!)}</span>
            )}
          </div>
        ) : (
          <>
            <button
              type="button"
              className={`ai-import-drop ${over ? 'is-over' : ''}`}
              disabled={!!reading}
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f) void read(f);
              }}
            >
              {reading ? <Loader2 size={22} className="spin" aria-hidden /> : <FileUp size={22} aria-hidden />}
              {reading ? (
                <>
                  <span>
                    <b>{reading.name}</b> · {formatBytes(reading.size)}
                  </span>
                  <span className="faint-s">{t('Lese den Export …')}</span>
                </>
              ) : preview ? (
                <>
                  <span>
                    <b>{preview.fileName}</b> · {formatBytes(preview.size)}
                  </span>
                  <span className="faint-s">
                    {[tn(preview.chats.length, '1 Chat gefunden', '{n} Chats gefunden'), years, attachments ? tn(attachments, '1 Anhang (nicht übernommen)', '{n} Anhänge (nicht übernommen)') : ''].filter(Boolean).join(' · ')}
                  </span>
                </>
              ) : (
                <>
                  <span>{t('ZIP-Datei des Exports oder conversations.json wählen')}</span>
                  <span className="faint-s">{t('ChatGPT: Einstellungen → Datenkontrollen → Daten exportieren. Claude: Einstellungen → Datenschutz → Daten exportieren.')}</span>
                </>
              )}
            </button>
            <input
              ref={input}
              type="file"
              hidden
              accept=".zip,.json,application/zip,application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void read(f);
              }}
            />
            {preview && (
              <>
                {(preview.broken > 0 || preview.more) && (
                  <p className="faint-s ai-import-note">
                    {[preview.broken ? tn(preview.broken, '1 Eintrag ist kein lesbarer Chat.', '{n} Einträge sind keine lesbaren Chats.') : '', preview.more ? t('Mehr als {n} Chats: der Rest bleibt draußen.', { n: preview.chats.length }) : ''].filter(Boolean).join(' ')}
                  </p>
                )}
                <div className="ai-import-list" role="group" aria-label={t('Chats zum Importieren')}>
                  <label className="ai-import-row">
                    <input type="checkbox" checked={all} disabled={!importable.length} onChange={() => setChosen(importSelection(importable.map((c) => ({ id: importKey(c) })), chosen, !all))} />
                    <span className="n">
                      <b>{t('Alle auswählen')}</b>
                    </span>
                    <span className="faint-s">{importable.length}</span>
                  </label>
                  {preview.chats.map((c) => {
                    const off = c.duplicate || c.expired;
                    return (
                      <label key={importKey(c)} className={`ai-import-row ${off ? 'is-off' : ''}`} title={c.model ? `${c.title}\n${c.model}` : c.title}>
                        <input
                          type="checkbox"
                          disabled={off}
                          checked={!off && chosen.has(importKey(c))}
                          onChange={(e) => {
                            const next = new Set(chosen);
                            if (e.target.checked) next.add(importKey(c));
                            else next.delete(importKey(c));
                            setChosen(next);
                          }}
                        />
                        <span className="n">{c.title || t('Neuer Chat')}</span>
                        <span className="faint-s">{c.duplicate ? t('schon importiert') : c.expired ? t('älter als die Aufbewahrung') : hitDate(c.updatedAt)}</span>
                      </label>
                    );
                  })}
                </div>
                {preview.retentionDays > 0 && preview.chats.some((c) => c.expired) && (
                  <p className="faint-s ai-import-note">{t('Chats, die länger als {n} Tage ruhen, würde die Aufbewahrungsfrist des Servers gleich wieder löschen – sie werden nicht importiert.', { n: preview.retentionDays })}</p>
                )}
                <div className="setting-item ai-import-setting">
                  <div className="setting-info">
                    <label className="setting-name" htmlFor="ai-import-folder">
                      {t('In Ordner')}
                    </label>
                  </div>
                  <div className="setting-control">
                    <select id="ai-import-folder" className="input small" value={folder} onChange={(e) => setFolder(e.target.value)}>
                      <option value={NEW_FOLDER}>{existing ? existing.name : t('{name} (neu)', { name: folderName })}</option>
                      <option value={NO_FOLDER}>{t('Kein Ordner')}</option>
                      {folders
                        .filter((f) => f.id !== existing?.id)
                        .map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
                <div className="setting-item ai-import-setting">
                  <div className="setting-info">
                    <span className="setting-name">{claudeOnly ? t('Tag „claude“ vergeben') : preview.sources.length > 1 ? t('Tags „chatgpt“ bzw. „claude“ vergeben') : t('Tag „chatgpt“ vergeben')}</span>
                  </div>
                  <div className="setting-control">
                    <Toggle label={t('Tag vergeben')} checked={tag} onChange={setTag} />
                  </div>
                </div>
              </>
            )}
            <p className="faint-s ai-import-note">{t('Die Datei wird nur auf deinem Server gelesen und danach gelöscht. Bilder und Dateien werden nicht übernommen, an ihrer Stelle steht ein Hinweis. Nichts geht an ein Modell, bis du einen Chat fortsetzt.')}</p>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ---------------- tags of a chat ---------------- */

const useTagsDialog = create<{ chat: AiChatSummary | null }>(() => ({ chat: null }));
export const openTagsDialog = (chat: AiChatSummary) => useTagsDialog.setState({ chat });

export function TagsDialogHost() {
  const chat = useTagsDialog((s) => s.chat);
  return chat ? <ChatTagsDialog key={chat.id} chat={chat} onClose={() => useTagsDialog.setState({ chat: null })} /> : null;
}

/** Tags of one chat: chips with ×, a field (Enter or comma adds, Backspace on an empty field takes the last), the tags in use as suggestions. */
export function ChatTagsDialog({ chat, onClose }: { chat: AiChatSummary; onClose: () => void }) {
  const chats = useAi((s) => s.chats);
  const [tags, setTags] = useState<string[]>(chat.tags ?? []);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const draft = normalizeChatTag(text);
  const used = useMemo(() => tagCounts(chats).map(([tag]) => tag), [chats]);
  const suggestions = tagSuggestions(used, tags, draft);
  const full = tags.length >= AI_CHAT_TAGS_MAX;
  const dirty = text.trim() !== '' || [...tags].sort().join('\n') !== [...(chat.tags ?? [])].sort().join('\n');

  const add = (raw: string) => {
    const tag = normalizeChatTag(raw);
    if (!tag || full) return false;
    setTags((list) => (list.includes(tag) ? list : [...list, tag]));
    setText('');
    return true;
  };
  const save = async () => {
    setSaving(true);
    const list = draft && !tags.includes(draft) && !full ? [...tags, draft] : tags;
    const done = await updateChat(chat.id, { tags: list });
    setSaving(false);
    if (done) onClose();
  };

  useEffect(() => field.current?.focus(), []);

  return (
    <Modal
      title={t('Tags')}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" disabled={saving || (text.trim() !== '' && !draft)} onClick={() => void save()}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <div className="modal-body ai-tags-edit">
        <div className="ai-tags-field" onClick={() => field.current?.focus()}>
          {tags.map((tag) => (
            <span key={tag} className="ai-ctag">
              #{tag}
              <button type="button" className="ai-ctag-x" aria-label={t('Tag {tag} entfernen', { tag })} onClick={() => setTags(tags.filter((x) => x !== tag))}>
                <X size={11} />
              </button>
            </span>
          ))}
          <input
            ref={field}
            className="ai-tags-input"
            value={text}
            disabled={full}
            placeholder={full ? t('Höchstens {n} Tags', { n: AI_CHAT_TAGS_MAX }) : t('Tag hinzufügen …')}
            aria-label={t('Tag hinzufügen')}
            aria-invalid={text.trim() !== '' && !draft}
            onChange={(e) => {
              const v = e.target.value;
              // A comma or a space ends a tag (tags have no spaces, like in Obsidian).
              if (/[,\s]$/.test(v) && add(v.slice(0, -1))) return;
              setText(v);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && text.trim()) {
                e.preventDefault();
                add(text);
              } else if (e.key === 'Backspace' && !text && tags.length) setTags(tags.slice(0, -1));
            }}
          />
        </div>
        {text.trim() !== '' && !draft && <p className="setting-desc ai-tags-hint">{t('Erlaubt sind Buchstaben, Ziffern, „-“, „_“ und „/“ (nicht nur Ziffern).')}</p>}
        {suggestions.length > 0 && (
          <div className="ai-tags-suggest" aria-label={t('Vorhandene Tags')} role="group">
            {suggestions.map((tag) => (
              <button key={tag} type="button" className="ai-ctag off" disabled={full} onClick={() => add(tag)}>
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
