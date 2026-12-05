import { useEffect, useState } from 'react';
import { Download, File, Image as ImageIcon, Trash2 } from 'lucide-react';
import { t, type AiAttachment, type AiChatFiles } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { download } from '../../lib/util';
import { navigate } from '../../lib/router';
import { confirm, EmptyState, Modal } from '../../components/ui';
import { useAttachmentUrl } from './Message';
import { refreshChat } from './store';
import { FileIcon } from './preview/FileIcon';
import { openPreview } from './preview/store';

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function Thumb({ file }: { file: AiAttachment }) {
  const url = useAttachmentUrl(file.kind === 'image' ? file.id : '');
  if (file.kind === 'image') return <span className="ai-files-thumb">{url ? <img src={url} alt="" /> : <ImageIcon size={15} />}</span>;
  // The kind as a coloured badge like on the chips (2.23).
  return <FileIcon file={file} />;
}

/**
 * The files of a chat (2.14.0, variant 3A chosen by the user): uploaded with questions, made by the AI, and the
 * workspace of code runs – each to download or delete.
 */
export function ChatFilesDialog({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const [files, setFiles] = useState<AiChatFiles | null>(null);
  const load = () =>
    api
      .aiChatFiles(chatId)
      .then(setFiles)
      .catch((e) => {
        toastError(e);
        onClose();
      });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  const remove = async (f: AiAttachment) => {
    // 2.23: a file of the library only leaves this chat; it stays under "Dateien" (and in its other chats).
    if (!(await confirm({ title: t('Aus dem Chat entfernen?'), message: t('„{name}“ wird aus diesem Chat entfernt; die KI sieht sie hier nicht mehr. Unter „Dateien“ bleibt sie erhalten.', { name: f.name }), okLabel: t('Entfernen'), danger: true }))) return;
    try {
      await api.deleteAiChatFile(chatId, f.id);
      await Promise.all([load(), refreshChat()]);
    } catch (e) {
      toastError(e);
    }
  };
  const removeWork = async (p?: string) => {
    if (!(await confirm({ title: p ? t('Datei löschen?') : t('Arbeitsordner leeren?'), message: p ? t('„{name}“ wird aus dem Arbeitsordner gelöscht.', { name: p }) : t('Alle Dateien im Arbeitsordner werden gelöscht.'), okLabel: t('Löschen'), danger: true }))) return;
    try {
      await api.deleteAiWorkspaceFile(chatId, p);
      await load();
    } catch (e) {
      toastError(e);
    }
  };
  const row = (f: AiAttachment) => (
    <li key={f.id} className="ai-files-row">
      {/* A click opens the preview (2.23; pictures: the lightbox); the dialog closes for it. */}
      <button
        type="button"
        className="ai-files-open"
        title={t('Vorschau: {name}', { name: f.name })}
        onClick={() => {
          onClose();
          openPreview({ source: 'file', id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind });
        }}
      >
        <Thumb file={f} />
        <span className="ai-files-name">{f.name}</span>
      </button>
      <span className="faint ai-files-size">{size(f.size)}</span>
      <button className="icon-btn small" title={t('Herunterladen')} aria-label={t('{name} herunterladen', { name: f.name })} onClick={() => void download(api.aiFilePath(f.id), f.name).catch(toastError)}>
        <Download size={14} />
      </button>
      <button className="icon-btn small" title={t('Aus dem Chat entfernen')} aria-label={t('{name} aus dem Chat entfernen', { name: f.name })} onClick={() => void remove(f)}>
        <Trash2 size={14} />
      </button>
    </li>
  );
  const total = files ? files.uploaded.length + files.made.length + files.workspace.length : 0;
  return (
    <Modal title={t('Dateien in diesem Chat')} onClose={onClose} className="ai-files-dialog" footer={
        <>
          {/* 2.23: the library with the files of all chats. */}
          <button
            className="link-btn"
            onClick={() => {
              onClose();
              navigate({ name: 'ai', chatId: null, gallery: true });
            }}
          >
            {t('Alle Dateien')}
          </button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        {!files ? (
          <EmptyState compact title={t('Lädt …')} />
        ) : !total ? (
          <EmptyState compact icon={<File size={20} />} title={t('Noch keine Dateien.')} hint={t('Hänge Dateien an eine Frage an, oder lass die KI welche erzeugen.')} />
        ) : (
          <>
            {files.uploaded.length > 0 && (
              <section>
                <h3 className="ai-files-head">{t('Hochgeladen')}</h3>
                <ul className="ai-files-list">{files.uploaded.map(row)}</ul>
              </section>
            )}
            {files.made.length > 0 && (
              <section>
                <h3 className="ai-files-head">{t('Von der KI erstellt')}</h3>
                <ul className="ai-files-list">{files.made.map(row)}</ul>
              </section>
            )}
            {files.workspace.length > 0 && (
              <section>
                <h3 className="ai-files-head">
                  {t('Arbeitsordner (für Code)')}
                  <button className="link-btn small" onClick={() => void removeWork()}>
                    {t('Leeren')}
                  </button>
                </h3>
                <ul className="ai-files-list">
                  {files.workspace.map((w) => (
                    <li key={w.path} className="ai-files-row">
                      <button
                        type="button"
                        className="ai-files-open"
                        title={t('Vorschau: {name}', { name: w.path })}
                        onClick={() => {
                          onClose();
                          openPreview({ source: 'workspace', chatId, path: w.path, name: w.path.split('/').pop() ?? w.path, size: w.size });
                        }}
                      >
                        <FileIcon file={{ name: w.path }} />
                        <span className="ai-files-name">{w.path}</span>
                      </button>
                      <span className="faint ai-files-size">{size(w.size)}</span>
                      <button className="icon-btn small" title={t('Herunterladen')} aria-label={t('{name} herunterladen', { name: w.path })} onClick={() => void download(api.aiWorkspaceFilePath(chatId, w.path), w.path.split('/').pop() ?? w.path).catch(toastError)}>
                        <Download size={14} />
                      </button>
                      <button className="icon-btn small" title={t('Löschen')} aria-label={t('{name} löschen', { name: w.path })} onClick={() => void removeWork(w.path)}>
                        <Trash2 size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
