import { useState } from 'react';
import { Copy, Download, FilePlus2, Paintbrush, RefreshCw, Save } from 'lucide-react';
import { t, type AiAttachment, type AiChatDTO, type AiMessageDTO } from '@vault/shared';
import { fileLinkIn } from '@vault/editor';
import { api } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { download } from '../../../lib/util';
import { editorViews } from '../../../workspace/editors';
import { ask, regenerate, useAi, type StreamInfo } from '../store';
import { paramsText } from './ImageHost';
import { openImageEditor, openLightbox, openSaveImage } from './ui';
import { useAttachmentUrl } from './urls';

/** The note a question was asked about (AI panel in a vault): where "In Notiz einfügen" puts a picture. */
function questionNote(chat: AiChatDTO, message: AiMessageDTO) {
  const ctx = chat.messages.find((m) => m.id === message.parentId)?.extra.context;
  return ctx ? { vaultId: ctx.vaultId, path: ctx.path } : null;
}

/** Saves a picture into the note's attachment folder and puts it where the cursor is (else at the end of the note). */
export async function insertIntoNote(fileId: string, note: { vaultId: string; path: string }) {
  const view = editorViews.get(note.path);
  try {
    const saved = await api.saveAiImage(fileId, { vaultId: note.vaultId, notePath: note.path, embed: !view });
    // In the vault's link format (the editor knows it), as an embed.
    if (view) view.dispatch(view.state.replaceSelection(fileLinkIn(view.state, saved.path, true)));
    toast(t('In die Notiz eingefügt: {path}', { path: saved.path }), 'success');
  } catch (e) {
    toastError(e);
  }
}

function GridImage({ file, onOpen, chat, message }: { file: AiAttachment; onOpen: () => void; chat: AiChatDTO; message: AiMessageDTO }) {
  const url = useAttachmentUrl(file.id);
  const config = useAi((s) => s.config);
  const note = questionNote(chat, message);
  return (
    <div className="ai-gen-image">
      <button type="button" className="ai-gen-image-open" title={t('Großansicht')} aria-label={t('{name} groß anzeigen', { name: file.name })} onClick={onOpen}>
        {url ? <img src={url} alt={file.name} /> : <span className="ai-gen-image-wait" />}
      </button>
      <div className="ai-gen-image-bar">
        {config?.imageGen && (
          <button type="button" title={t('Bearbeiten')} aria-label={t('Bild bearbeiten')} onClick={() => openImageEditor({ kind: 'ai', id: file.id, name: file.name, chatId: chat.id })}>
            <Paintbrush size={15} />
          </button>
        )}
        {note ? (
          <button type="button" title={t('In Notiz einfügen')} aria-label={t('In Notiz einfügen')} onClick={() => void insertIntoNote(file.id, note)}>
            <FilePlus2 size={15} />
          </button>
        ) : (
          <button type="button" title={t('In Vault speichern')} aria-label={t('In Vault speichern')} onClick={() => openSaveImage({ fileId: file.id, name: file.name })}>
            <Save size={15} />
          </button>
        )}
        <button type="button" title={t('Herunterladen')} aria-label={t('{name} herunterladen', { name: file.name })} onClick={() => void download(api.aiFilePath(file.id), file.name).catch(toastError)}>
          <Download size={15} />
        </button>
      </div>
    </div>
  );
}

/** The pictures of an answer (made by an image model or a tool): grid, actions on each, large view on a click. */
export function AnswerImages({ files, chat, message }: { files: AiAttachment[]; chat: AiChatDTO; message: AiMessageDTO }) {
  if (!files.length) return null;
  const items = files.map((f) => ({ id: f.id, name: f.name }));
  return (
    <div className={`ai-gen-grid ${files.length > 1 ? 'is-many' : ''}`}>
      {files.map((f, i) => (
        <GridImage key={f.id} file={f} chat={chat} message={message} onOpen={() => openLightbox(items, i)} />
      ))}
    </div>
  );
}

/** While a picture is made: the picture as it forms (where the service sends one) and the progress. */
export function ImageForming({ stream }: { stream: StreamInfo }) {
  if (!stream.preview && stream.progress === undefined) return null;
  return (
    <div className="ai-gen-forming" aria-hidden="true">
      {stream.preview ? <img src={stream.preview} alt="" /> : <span className="ai-gen-forming-blank" />}
      {stream.progress !== undefined && <span className="ai-gen-forming-pct">{Math.round(stream.progress * 100)} %</span>}
    </div>
  );
}

/** Under the answer of an image model: what made it, the prompt, and what to do next. */
export function ImageAnswerBar({ chat, message }: { chat: AiChatDTO; message: AiMessageDTO }) {
  const [showPrompt, setShowPrompt] = useState(false);
  const config = useAi((s) => s.config);
  const busy = useAi((s) => Object.values(s.streams).some((x) => x.chatId === chat.id));
  const meta = message.extra.image;
  const first = message.attachments.find((a) => a.kind === 'image');
  if (!meta || !first) return null;
  const model = config?.models.find((m) => m.id === message.modelId);
  const note = questionNote(chat, message);
  const variants = () =>
    void ask(meta.prompt, [], undefined, { modelId: message.modelId ?? undefined, image: { refs: [first.id], params: { ...meta.params, seed: undefined, n: 1, ...(model?.image?.caps.strength ? { strength: 0.6 } : {}) } } }).catch(() => undefined);
  return (
    <div className="ai-gen-meta">
      <div className="ai-gen-meta-line">
        {[message.modelName, ...paramsText(meta.params)].filter(Boolean).join(' · ')}
        {meta.seeds?.length === 1 && meta.seeds[0] !== null && <span> · {t('Seed {n}', { n: meta.seeds[0] })}</span>}
        <button type="button" className="ai-link" aria-expanded={showPrompt} onClick={() => setShowPrompt(!showPrompt)}>
          {showPrompt ? t('Prompt ausblenden') : t('Prompt anzeigen')}
        </button>
      </div>
      {showPrompt && (
        <div className="ai-gen-prompt">
          <div>{meta.prompt}</div>
          {meta.revisedPrompt && meta.revisedPrompt !== meta.prompt && (
            <div className="faint">
              <strong>{t('Überarbeitet')}:</strong> {meta.revisedPrompt}
            </div>
          )}
        </div>
      )}
      <div className="ai-gen-actions">
        <button className="btn small" disabled={busy} onClick={() => void regenerate(message)}>
          <RefreshCw size={13} /> {t('Neu erzeugen')}
        </button>
        {model?.image?.caps.edit && (
          <button className="btn small" disabled={busy} onClick={variants}>
            <Copy size={13} /> {t('Varianten')}
          </button>
        )}
        {config?.imageGen && (
          <button className="btn small" disabled={busy} onClick={() => openImageEditor({ kind: 'ai', id: first.id, name: first.name, chatId: chat.id })}>
            <Paintbrush size={13} /> {t('Bearbeiten')}
          </button>
        )}
        {note ? (
          <button className="btn small" onClick={() => void insertIntoNote(first.id, note)}>
            <FilePlus2 size={13} /> {t('In Notiz einfügen')}
          </button>
        ) : (
          <button className="btn small" onClick={() => openSaveImage({ fileId: first.id, name: first.name })}>
            <Save size={13} /> {t('In Vault speichern')}
          </button>
        )}
      </div>
    </div>
  );
}
