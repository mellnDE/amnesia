import { AlertTriangle, Download } from 'lucide-react';
import { t, type AiAttachment } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toastError } from '../../../lib/store';
import { download } from '../../../lib/util';
import { useAttachmentUrl } from '../images/urls';
import { openLightbox } from '../images/ui';
import { FileIcon } from './FileIcon';
import { fileMeta } from './kinds';
import { openPreview, previewKey, usePreview } from './store';

const fileTarget = (a: AiAttachment) => ({ source: 'file' as const, id: a.id, name: a.name, size: a.size, mime: a.mime, kind: a.kind });

/** Whether this chat file is the one in the preview (its chip shows as active). */
const useActive = (id: string) => usePreview((s) => !!id && previewKey(s.target) === `f:${id}`);

/**
 * An attachment of a question or of the input (2.23: two lines, the type as a coloured badge). A click opens the
 * preview (pictures: the lightbox). `warn`: a hint on the chip (a picture the chosen model does not see, Q-46).
 */
export function AttachmentChip({ a, onRemove, busy, warn }: { a: AiAttachment; onRemove?: () => void; busy?: boolean; warn?: string }) {
  const url = useAttachmentUrl(a.kind === 'image' ? a.id : '');
  const active = useActive(a.id);
  const ready = !!a.id && !busy;
  const warnBadge = warn && (
    <span className="ai-attachment-warn" role="img" aria-label={warn}>
      <AlertTriangle size={11} />
    </span>
  );
  const remove = onRemove && (
    <button type="button" className="ai-attachment-remove" aria-label={t('{name} entfernen', { name: a.name })} onClick={onRemove}>
      ×
    </button>
  );
  if (a.kind === 'image')
    return (
      <div className={`ai-attachment kind-image ${busy ? 'is-busy' : ''} ${warn ? 'is-warn' : ''}`} title={warn ? `${a.name}\n${warn}` : a.name}>
        {remove}
        <button type="button" className="ai-answer-file-open" disabled={!ready} aria-label={t('{name} groß anzeigen', { name: a.name })} onClick={() => openLightbox([{ id: a.id, name: a.name }])}>
          {url ? <img src={url} alt={a.name} /> : <FileIcon file={a} />}
        </button>
        {warnBadge}
      </div>
    );
  return (
    <div className={`ai-attachment ai-answer-file is-user ${busy ? 'is-busy' : ''} ${warn ? 'is-warn' : ''} ${active ? 'is-active' : ''}`} title={warn ? `${a.name}\n${warn}` : a.name}>
      {/* First in the DOM (placed at the corner): the input's chips keep "the first button removes". */}
      {remove}
      <button type="button" className="ai-answer-file-open" disabled={!ready} aria-label={t('Vorschau: {name}', { name: a.name })} onClick={() => openPreview(fileTarget(a))}>
        <FileIcon file={a} />
        <span className="ai-answer-file-text">
          <span className="ai-attachment-name">{a.name}</span>
          <span className="faint">{busy ? t('Lädt …') : fileMeta(a)}</span>
        </span>
      </button>
      {warnBadge}
    </div>
  );
}

/** Files a tool made for the answer (a script's outputs): a click previews, the arrow downloads; pictures show in AnswerImages. */
export function AnswerFiles({ files }: { files: AiAttachment[] }) {
  return (
    <div className="ai-answer-files">
      {files.map((f) => (
        <AnswerFile key={f.id} f={f} />
      ))}
    </div>
  );
}

function AnswerFile({ f }: { f: AiAttachment }) {
  const active = useActive(f.id);
  return (
    <div className={`ai-attachment ai-answer-file ${active ? 'is-active' : ''}`}>
      <button type="button" className="ai-answer-file-open" title={t('Vorschau: {name}', { name: f.name })} aria-label={t('Vorschau: {name}', { name: f.name })} onClick={() => openPreview(fileTarget(f))}>
        <FileIcon file={f} />
        <span className="ai-answer-file-text">
          <span className="ai-attachment-name">{f.name}</span>
          <span className="faint">{fileMeta(f)}</span>
        </span>
      </button>
      <button type="button" className="icon-btn small ai-answer-file-dl" title={t('Herunterladen')} aria-label={t('{name} herunterladen', { name: f.name })} onClick={() => void download(api.aiFilePath(f.id), f.name).catch(toastError)}>
        <Download size={15} />
      </button>
    </div>
  );
}
