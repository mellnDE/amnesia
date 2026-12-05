import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Download, MessageSquare, Paintbrush, Save, Sparkles, Trash2, X } from 'lucide-react';
import { basename, locale, t, type AiGeneratedImage, type AiImageParams, type VaultDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { settingsNow } from '../../../lib/settings';
import { toast, toastError } from '../../../lib/store';
import { download } from '../../../lib/util';
import { confirm, Modal } from '../../../components/ui';
import { Segmented, ToggleSetting } from '../../../components/settings-ui';
import { useAi } from '../store';
import { MaskEditor } from './MaskEditor';
import { dialogAbove, imageModels, openImageEditor, openSaveImage, ratioBox, useImageUi, type LightboxItem } from './ui';
import { forgetBlob, useAttachmentUrl } from './urls';
import { JobProgress, useImageJob } from './job';

/** The overlays of the image generation (large view, mask editor, saving, "Bild erzeugen…"), above everything. */
export function ImageHost() {
  const { lightbox, editor, save, generate } = useImageUi();
  return (
    <>
      {lightbox && <Lightbox items={lightbox.items} index={lightbox.index} />}
      {editor && <MaskEditor source={editor.source} onClose={() => useImageUi.setState({ editor: null })} />}
      {save && <SaveImageDialog {...save} />}
      {generate && <GenerateImageDialog {...generate} />}
    </>
  );
}

/** Shown values of the parameters of a picture (large view, answers). */
export function paramsText(p: AiImageParams, img?: { width: number; height: number }): string[] {
  const out: string[] = [];
  if (img) out.push(`${img.width}×${img.height}`);
  else if (p.size && p.size !== 'auto') out.push(p.size.replace('x', '×'));
  if (p.aspect) out.push(p.aspect);
  if (p.resolution) out.push(p.resolution);
  if (p.quality && p.quality !== 'auto') out.push(t('Qualität {q}', { q: qualityName(p.quality) }));
  if (p.style) out.push(p.style);
  if (p.steps) out.push(t('{n} Schritte', { n: p.steps }));
  if (p.background === 'transparent') out.push(t('transparent'));
  return out;
}

export const qualityName = (q: string) => ({ auto: t('Auto'), low: t('Niedrig'), medium: t('Mittel'), high: t('Hoch'), xhigh: t('Sehr hoch'), max: t('Maximal'), standard: t('Standard'), hd: 'HD' })[q] ?? q;

/* ---------------- large view ---------------- */

function Lightbox({ items, index }: { items: LightboxItem[]; index: number }) {
  const item = items[index];
  const url = useAttachmentUrl(item?.id ?? '');
  const [info, setInfo] = useState<AiGeneratedImage | null>(null);
  const config = useAi((s) => s.config);
  const close = () => useImageUi.setState({ lightbox: null });
  const go = (d: number) => useImageUi.setState({ lightbox: { items, index: (index + d + items.length) % items.length } });
  useEffect(() => {
    setInfo(null);
    if (!item || item.plain) return;
    let alive = true;
    // Pictures made by a model have their prompt and settings; others (uploads, outputs of code) only a name.
    api
      .aiImageInfo(item.id)
      .then((i) => alive && setInfo(i))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [item?.id, item?.plain]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // "In Vault speichern" and "Bild löschen?" open above the large view: their keys are theirs.
      if (dialogAbove()) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight' && items.length > 1) go(1);
      else if (e.key === 'ArrowLeft' && items.length > 1) go(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  if (!item) return null;
  const remove = async () => {
    if (!(await confirm({ title: t('Bild löschen?'), message: t('Das Bild verschwindet aus „Dateien“ und aus allen Chats, in denen es vorkommt.'), okLabel: t('Löschen'), danger: true }))) return;
    try {
      await api.deleteAiImage(item.id);
      forgetBlob(api.aiFilePath(item.id));
      window.dispatchEvent(new CustomEvent('vault:ai-image-deleted', { detail: item.id }));
      const rest = items.filter((x) => x.id !== item.id);
      useImageUi.setState({ lightbox: rest.length ? { items: rest, index: Math.min(index, rest.length - 1) } : null });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="ai-lightbox" role="dialog" aria-modal="true" aria-label={t('Großansicht')} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="ai-lightbox-pic" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        {url && <img src={url} alt={info?.prompt ?? item.name} />}
        {items.length > 1 && (
          <>
            <button className="ai-lightbox-nav is-prev" aria-label={t('Vorheriges Bild')} onClick={() => go(-1)}>
              <ChevronLeft size={22} />
            </button>
            <button className="ai-lightbox-nav is-next" aria-label={t('Nächstes Bild')} onClick={() => go(1)}>
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      <aside className="ai-lightbox-info">
        <div className="ai-lightbox-head">
          <strong>{info ? info.prompt.split('\n')[0].slice(0, 80) : item.name}</strong>
          <button className="icon-btn" aria-label={t('Schließen')} onClick={close}>
            <X size={18} />
          </button>
        </div>
        {info && (
          <>
            <div className="ai-lightbox-prompt">{info.prompt}</div>
            {info.revisedPrompt && info.revisedPrompt !== info.prompt && (
              <details className="ai-lightbox-revised">
                <summary>{t('Überarbeiteter Prompt')}</summary>
                <div>{info.revisedPrompt}</div>
              </details>
            )}
            <dl className="ai-lightbox-kv">
              <dt>{t('Modell')}</dt>
              <dd>{info.modelName || '–'}</dd>
              <dt>{t('Größe')}</dt>
              <dd>
                {info.width}×{info.height}
              </dd>
              {paramsText(info.params).filter((x) => !/^\d+×\d+$/.test(x)).length > 0 && (
                <>
                  <dt>{t('Einstellungen')}</dt>
                  <dd>{paramsText(info.params).filter((x) => !/^\d+×\d+$/.test(x)).join(' · ')}</dd>
                </>
              )}
              <dt>{t('Seed')}</dt>
              <dd>{info.seed ?? '–'}</dd>
              <dt>{t('Erzeugt')}</dt>
              <dd>{new Date(info.createdAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })}</dd>
            </dl>
          </>
        )}
        <div className="ai-lightbox-actions">
          {config?.imageGen && (
            <button className="btn small primary" onClick={() => openImageEditor({ kind: 'ai', id: item.id, name: item.name, chatId: info?.chatId ?? null })}>
              <Paintbrush size={14} /> {t('Bearbeiten')}
            </button>
          )}
          <button className="btn small" onClick={() => openSaveImage({ fileId: item.id, name: item.name })}>
            <Save size={14} /> {t('In Vault speichern')}
          </button>
          <button className="btn small" title={t('Herunterladen')} aria-label={t('Herunterladen')} onClick={() => void download(api.aiFilePath(item.id), item.name).catch(toastError)}>
            <Download size={14} />
          </button>
          {info && (
            <button
              className="btn small"
              onClick={() => {
                useAi.setState({ draftText: info.prompt, ...(info.modelId ? { draftModel: info.modelId } : {}), imageParams: { ...info.params, seed: undefined } });
                close();
                navigate({ name: 'ai', chatId: null });
              }}
            >
              <Copy size={14} /> {t('Prompt übernehmen')}
            </button>
          )}
          {info?.chatId && !location.hash.startsWith(`#/ai/${info.chatId}`) && (
            <button
              className="btn small"
              onClick={() => {
                close();
                navigate({ name: 'ai', chatId: info.chatId });
              }}
            >
              <MessageSquare size={14} /> {t('Chat öffnen')}
            </button>
          )}
          {info && (
            <button className="btn small danger solid" title={t('Bild löschen')} aria-label={t('Bild löschen')} onClick={() => void remove()}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

/* ---------------- saving into a vault ---------------- */

function SaveImageDialog({ fileId, name, vaultId: preset, notePath, embed: embedPreset }: { fileId: string; name: string; vaultId?: string; notePath?: string; embed?: boolean }) {
  const close = () => useImageUi.setState({ save: null });
  const [vaults, setVaults] = useState<VaultDTO[] | null>(null);
  const [vaultId, setVaultId] = useState(preset ?? '');
  const [folder, setFolder] = useState('');
  const [fileName, setFileName] = useState(name);
  const [embed, setEmbed] = useState(!!embedPreset);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api
      .vaults()
      .then((list) => {
        const writable = list.filter((v) => v.role !== 'viewer');
        setVaults(writable);
        setVaultId((v) => v || writable[0]?.id || '');
      })
      .catch(toastError);
  }, []);
  const note = vaultId === preset ? notePath : undefined;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vaultId) return;
    setSaving(true);
    try {
      const r = await api.saveAiImage(fileId, { vaultId, ...(folder.trim() ? { folder: folder.trim() } : {}), name: fileName.trim() || name, ...(note ? { notePath: note, embed } : {}) });
      close();
      toast(r.embedded ? t('Gespeichert und in die Notiz eingefügt: {path}', { path: r.path }) : t('Gespeichert: {path}', { path: r.path }), 'success');
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={t('In Vault speichern')}
      onClose={close}
      footer={
        <>
          <button className="btn" type="button" onClick={close}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="ai-image-save" disabled={saving || !vaultId}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="ai-image-save" className="modal-body" onSubmit={submit}>
        <div className="field">
          <label htmlFor="ai-image-vault">{t('Vault')}</label>
          <select id="ai-image-vault" className="input" value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
            {(vaults ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          {vaults && !vaults.length && <span className="faint">{t('Kein Vault, in den du schreiben darfst.')}</span>}
        </div>
        <div className="field">
          <label htmlFor="ai-image-folder">{t('Ordner')}</label>
          <input id="ai-image-folder" className="input" value={folder} placeholder={note ? t('Anhang-Ordner der Notiz') : t('Anhang-Ordner des Vaults')} onChange={(e) => setFolder(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="ai-image-name">{t('Dateiname')}</label>
          <input id="ai-image-name" className="input" value={fileName} onChange={(e) => setFileName(e.target.value)} />
        </div>
        {note && <ToggleSetting name={t('In „{note}“ einfügen', { note: basename(note) })} checked={embed} onChange={setEmbed} />}
      </form>
    </Modal>
  );
}

/* ---------------- "Bild erzeugen…" (editor, gallery) ---------------- */

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'];

/**
 * The ratios offered for a model (W-10): all of the common ones it supports (no cut-off, so 3:2/2:3 from the
 * settings stay choosable), and the one to use when the current choice is not among them.
 */
function aspectChoice(supported: string[] | undefined, current: string): { options: string[]; active: string } {
  const common = supported?.length ? supported.filter((a) => ASPECTS.includes(a)) : ASPECTS;
  const options = common.length ? common : (supported ?? ASPECTS).slice(0, ASPECTS.length);
  if (options.includes(current)) return { options, active: current };
  const preferred = settingsNow().ai.imageAspect;
  return { options, active: options.includes(preferred) ? preferred : options.includes('1:1') ? '1:1' : options[0] };
}

function GenerateImageDialog({ prompt: initial, vaultId, notePath, fromNote, insert }: { prompt: string; vaultId?: string; notePath?: string; fromNote?: boolean; insert?: (path: string) => void }) {
  const config = useAi((s) => s.config);
  const models = useMemo(() => imageModels(config?.models), [config?.models]);
  const [prompt, setPrompt] = useState(initial);
  const [modelId, setModelId] = useState(config?.imageGen?.defaultModel ?? models[0]?.id ?? '');
  const [aspect, setAspect] = useState(() => settingsNow().ai.imageAspect || '1:1');
  const [enhance, setEnhance] = useState(false);
  const job = useImageJob();
  const close = () => {
    job.stop();
    useImageUi.setState({ generate: null });
  };
  useEffect(() => {
    if (!config) void import('../store').then((m) => m.loadAi());
  }, [config]);
  // Opened before the AI settings were loaded (e.g. straight into a vault): the default once they are there.
  useEffect(() => {
    if (!modelId && models.length) setModelId(config?.imageGen?.defaultModel && models.some((m) => m.id === config.imageGen?.defaultModel) ? config.imageGen.defaultModel : models[0].id);
  }, [models, modelId, config?.imageGen?.defaultModel]);
  const model = models.find((m) => m.id === modelId);
  // The shown choice is always one of the options; another model falls back to the default (settings, else 1:1).
  const { options: aspects, active: activeAspect } = aspectChoice(model?.image?.caps.aspects, aspect);
  useEffect(() => {
    if (activeAspect !== aspect) setAspect(activeAspect);
  }, [activeAspect, aspect]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || !modelId) return;
    const r = await job.run({ prompt: prompt.trim(), modelId, params: { aspect: activeAspect }, ...(enhance ? { enhance: true } : {}), ...(fromNote && vaultId && notePath ? { note: { vaultId, path: notePath } } : {}) });
    const img = r?.images[0];
    if (!img) return;
    if (vaultId && notePath) {
      try {
        const saved = await api.saveAiImage(img.id, { vaultId, notePath });
        insert?.(saved.path);
        toast(t('Bild eingefügt: {path}', { path: saved.path }), 'success');
      } catch (err) {
        toastError(err);
        return;
      }
      useImageUi.setState({ generate: null });
      return;
    }
    // Without a note: the gallery shows it, the large view opens it.
    window.dispatchEvent(new CustomEvent('vault:ai-image-made'));
    useImageUi.setState({ generate: null, lightbox: { items: r!.images.map((i) => ({ id: i.id, name: i.name })), index: 0 } });
  };
  return (
    <Modal
      title={t('Bild erzeugen')}
      onClose={close}
      footer={
        <>
          <button className="btn" type="button" onClick={close}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="ai-image-generate" disabled={job.busy || !prompt.trim() || !modelId}>
            <Sparkles size={14} /> {t('Erzeugen')}
          </button>
        </>
      }
    >
      <form id="ai-image-generate" className="modal-body ai-image-generate" onSubmit={submit}>
        {!models.length ? (
          <p className="faint">{t('Es ist kein Bildmodell eingerichtet. Ein Admin kann eins unter Administration → Ask AI hinzufügen.')}</p>
        ) : (
          <>
            <textarea className="input" rows={3} value={prompt} placeholder={t('Beschreibe das Bild …')} aria-label={t('Beschreibung des Bildes')} onChange={(e) => setPrompt(e.target.value)} autoFocus />
            <div className="ai-image-generate-row">
              <select className="input small" aria-label={t('Bildmodell')} value={modelId} onChange={(e) => setModelId(e.target.value)}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <Segmented
                label={t('Seitenverhältnis')}
                value={activeAspect}
                options={aspects.map((a) => ({ value: a, label: a, icon: <span className="ai-ratio" style={ratioBox(a)} /> }))}
                onChange={setAspect}
              />
            </div>
            {config?.imageGen?.enhance === 'optional' && (
              <ToggleSetting name={t('Prompt verbessern')} desc={t('Das Aufgabenmodell formuliert die Beschreibung aus')} checked={enhance} onChange={setEnhance} />
            )}
            {vaultId && notePath && <p className="faint small">{t('Das Bild kommt in den Anhang-Ordner der Notiz und an die Stelle des Cursors.')}</p>}
            <JobProgress job={job} />
          </>
        )}
      </form>
    </Modal>
  );
}
