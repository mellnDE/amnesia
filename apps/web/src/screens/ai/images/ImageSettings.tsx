import { useRef, useState } from 'react';
import { usePopover } from '../../../lib/use-popover';
import { Image as ImageIcon, Sparkles, X } from 'lucide-react';
import { t, type AiImageCaps, type AiImageParams, type AiModelInfo } from '@vault/shared';
import { useFitInView } from '../fit-pop';
import { useSettings } from '../../../lib/settings';
import { Segmented, Toggle } from '../../../components/settings-ui';
import { nextImageRef, useAi } from '../store';
import { qualityName } from './ImageHost';
import { ratioBox, sizeLabel } from './ui';
import { useAttachmentUrl } from './urls';

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];

/** The size choices of a model: its aspect ratios, its listed sizes, or common ratios for free sizes. */
function sizeChoices(caps: AiImageCaps): { kind: 'aspect' | 'size'; values: string[] } {
  if (caps.size === 'aspect') return { kind: 'aspect', values: caps.aspects ?? ASPECTS };
  if (caps.size === 'list') return { kind: 'size', values: caps.sizes ?? [] };
  return { kind: 'aspect', values: ASPECTS };
}

/** Short summary for the chip ("16:9 · 2 Bilder · Hoch"). */
function summary(p: AiImageParams, caps: AiImageCaps): string {
  const parts: string[] = [];
  if (p.aspect) parts.push(p.aspect);
  else if (p.size) parts.push(sizeLabel(p.size));
  if ((p.n ?? 1) > 1) parts.push(t('{n} Bilder', { n: p.n ?? 1 }));
  if (p.quality && p.quality !== 'auto' && caps.qualities) parts.push(qualityName(p.quality));
  if (p.background === 'transparent') parts.push(t('transparent'));
  return parts.join(' · ') || t('Bild');
}

/**
 * The settings of the next picture (2.17.0): a chip in the input while an image model is chosen. Only what the
 * model can: format (ratio or size), count, quality, background, seed, negative prompt, steps, CFG, sampler, style,
 * strength. Kept for the following pictures of the session.
 */
export function ImageChip({ model }: { model: AiModelInfo }) {
  const params = useAi((s) => s.imageParams);
  const cfg = useAi((s) => s.config);
  const userAspect = useSettings((s) => s.settings.ai.imageAspect);
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useFitInView(pop, open);
  usePopover(box, open, () => setOpen(false));
  const caps = model.image?.caps;
  if (!caps) return null;
  const defaults = model.image?.defaults ?? {};
  const value = { ...defaults, ...(userAspect && !params.size && !defaults.size && caps.size !== 'list' ? { aspect: userAspect } : {}), ...params };
  const set = (patch: AiImageParams) => useAi.setState({ imageParams: { ...useAi.getState().imageParams, ...patch } });
  const choices = sizeChoices(caps);
  const maxN = Math.min(caps.maxN, cfg?.imageGen?.maxPerRequest ?? 4, 4);
  const seg = (label: string, values: string[], current: string | undefined, onPick: (v: string) => void, render?: (v: string) => string | { label: string; icon?: React.ReactNode }) => (
    <div className="ai-img-field">
      <div className="ai-img-label">{label}</div>
      <Segmented
        label={label}
        value={current ?? ''}
        options={values.map((v) => {
          const r = render ? render(v) : v;
          return { value: v, ...(typeof r === 'string' ? { label: r } : r) };
        })}
        onChange={onPick}
      />
    </div>
  );
  return (
    <div ref={box} className="ai-mcp ai-img-settings">
      <button type="button" className="ai-chip is-on" aria-expanded={open} aria-haspopup="dialog" title={t('Bild-Einstellungen')} aria-label={t('Bild-Einstellungen: {s}', { s: summary(value, caps) })} onClick={() => setOpen(!open)}>
        <ImageIcon size={14} />
        <span>{summary(value, caps)}</span>
      </button>
      {open && (
        <div ref={pop} className="ai-think-pop ai-img-pop" role="dialog" aria-label={t('Bild-Einstellungen')}>
          <div className="ai-mcp-head">{t('Bild-Einstellungen')}</div>
          {choices.values.length > 0 &&
            (choices.kind === 'aspect'
              ? seg(t('Format'), choices.values, value.aspect ?? (value.size ? undefined : choices.values[0]), (v) => set({ aspect: v, size: undefined }), (v) => ({
                  label: v,
                  icon: <span className="ai-ratio" style={ratioBox(v)} />,
                }))
              : seg(t('Größe'), choices.values, value.size ?? choices.values[0], (v) => set({ size: v, aspect: undefined }), (v) => ({
                  label: sizeLabel(v),
                  icon: v !== 'auto' ? <span className="ai-ratio" style={ratioBox(v)} /> : undefined,
                })))}
          {caps.resolutions && caps.resolutions.length > 1 && seg(t('Auflösung'), caps.resolutions, value.resolution ?? caps.resolutions[0], (v) => set({ resolution: v }))}
          <div className="ai-img-two">
            {maxN > 1 && seg(t('Anzahl'), Array.from({ length: maxN }, (_, i) => String(i + 1)), String(value.n ?? 1), (v) => set({ n: Number(v) }))}
            {caps.qualities && seg(t('Qualität'), caps.qualities, value.quality ?? caps.qualities[0], (v) => set({ quality: v }), qualityName)}
          </div>
          {caps.styles && (
            <div className="ai-img-field">
              <label className="ai-img-label" htmlFor="ai-img-style">
                {t('Stil')}
              </label>
              <select id="ai-img-style" className="input small" value={value.style ?? ''} onChange={(e) => set({ style: e.target.value || undefined })}>
                <option value="">{t('Ohne')}</option>
                {caps.styles.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          )}
          {caps.transparent && (
            <div className="ai-mcp-row is-builtin">
              <span className="ai-mcp-name">{t('Transparenter Hintergrund')}</span>
              <Toggle label={t('Transparenter Hintergrund')} checked={value.background === 'transparent'} onChange={(on) => set({ background: on ? 'transparent' : undefined, ...(on ? { format: 'png' } : {}) })} />
            </div>
          )}
          {(caps.seed || caps.negative || caps.steps || caps.guidance || caps.samplers || caps.strength || caps.formats || caps.safety || caps.promptUpsampling) && (
            <details className="ai-img-more">
              <summary>{t('Mehr')}</summary>
              {caps.negative && (
                <div className="ai-img-field">
                  <label className="ai-img-label" htmlFor="ai-img-neg">
                    {t('Nicht im Bild (Negativ-Prompt)')}
                  </label>
                  <input id="ai-img-neg" className="input small" value={value.negative ?? ''} placeholder={t('z. B. Text, Wasserzeichen')} onChange={(e) => set({ negative: e.target.value || undefined })} />
                </div>
              )}
              {caps.seed && (
                <div className="ai-img-field">
                  <label className="ai-img-label" htmlFor="ai-img-seed">
                    {t('Seed (leer = zufällig)')}
                  </label>
                  <input id="ai-img-seed" className="input small" inputMode="numeric" value={value.seed ?? ''} placeholder={t('zufällig')} onChange={(e) => set({ seed: /^\d+$/.test(e.target.value) ? Number(e.target.value) : undefined })} />
                </div>
              )}
              <div className="ai-img-two">
                {caps.steps && (
                  <div className="ai-img-field">
                    <label className="ai-img-label" htmlFor="ai-img-steps">
                      {t('Schritte')}
                    </label>
                    <input id="ai-img-steps" className="input small" type="number" min={caps.steps[0]} max={caps.steps[1]} value={value.steps ?? ''} placeholder={t('Standard')} onChange={(e) => set({ steps: e.target.value ? Number(e.target.value) : undefined })} />
                  </div>
                )}
                {caps.guidance && (
                  <div className="ai-img-field">
                    <label className="ai-img-label" htmlFor="ai-img-cfg">
                      {t('CFG / Guidance')}
                    </label>
                    <input id="ai-img-cfg" className="input small" type="number" step={0.5} min={caps.guidance[0]} max={caps.guidance[1]} value={value.guidance ?? ''} placeholder={t('Standard')} onChange={(e) => set({ guidance: e.target.value ? Number(e.target.value) : undefined })} />
                  </div>
                )}
              </div>
              {(caps.samplers || caps.schedulers) && (
                <div className="ai-img-two">
                  {caps.samplers && (
                    <div className="ai-img-field">
                      <label className="ai-img-label" htmlFor="ai-img-sampler">
                        {t('Sampler')}
                      </label>
                      <select id="ai-img-sampler" className="input small" value={value.sampler ?? ''} onChange={(e) => set({ sampler: e.target.value || undefined })}>
                        <option value="">{t('Standard')}</option>
                        {caps.samplers.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  {caps.schedulers && (
                    <div className="ai-img-field">
                      <label className="ai-img-label" htmlFor="ai-img-scheduler">
                        {t('Scheduler')}
                      </label>
                      <select id="ai-img-scheduler" className="input small" value={value.scheduler ?? ''} onChange={(e) => set({ scheduler: e.target.value || undefined })}>
                        <option value="">{t('Standard')}</option>
                        {caps.schedulers.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
              {caps.strength && (
                <div className="ai-img-field">
                  <label className="ai-img-label" htmlFor="ai-img-strength">
                    {t('Stärke beim Bearbeiten: {n} %', { n: Math.round((value.strength ?? 0.6) * 100) })}
                  </label>
                  <input id="ai-img-strength" type="range" min={0.05} max={1} step={0.05} value={value.strength ?? 0.6} onChange={(e) => set({ strength: Number(e.target.value) })} />
                </div>
              )}
              {caps.formats && caps.formats.length > 1 && seg(t('Dateiformat'), caps.formats, value.format ?? caps.formats[0], (v) => set({ format: v as AiImageParams['format'] }), (v) => v.toUpperCase())}
              {caps.safety && (
                <div className="ai-img-field">
                  <label className="ai-img-label" htmlFor="ai-img-safety">
                    {t('Toleranz des Filters: {n}', { n: value.safety ?? 2 })}
                  </label>
                  <input id="ai-img-safety" type="range" min={caps.safety[0]} max={caps.safety[1]} step={1} value={value.safety ?? 2} onChange={(e) => set({ safety: Number(e.target.value) })} />
                </div>
              )}
              {caps.moderation && (
                <div className="ai-mcp-row is-builtin">
                  <span className="ai-mcp-name">{t('Weniger strenge Moderation')}</span>
                  <Toggle label={t('Weniger strenge Moderation')} checked={value.moderation === 'low'} onChange={(on) => set({ moderation: on ? 'low' : undefined })} />
                </div>
              )}
              {caps.promptUpsampling && (
                <div className="ai-mcp-row is-builtin">
                  <span className="ai-mcp-name">{t('Prompt vom Dienst erweitern lassen')}</span>
                  <Toggle label={t('Prompt vom Dienst erweitern lassen')} checked={!!value.promptUpsampling} onChange={(on) => set({ promptUpsampling: on })} />
                </div>
              )}
            </details>
          )}
          <button type="button" className="link-btn ai-img-reset" onClick={() => useAi.setState({ imageParams: {} })}>
            {t('Zurücksetzen')}
          </button>
        </div>
      )}
    </div>
  );
}

/** "Prompt verbessern" (2.17.0): the prompt helper rewrites the prompt before the picture (when the admin offers it). */
export function EnhanceChip() {
  const on = useAi((s) => s.imageEnhance);
  const mode = useAi((s) => s.config?.imageGen?.enhance);
  if (mode !== 'optional') return null;
  return (
    <button type="button" className={`ai-chip ${on ? 'is-on' : ''}`} aria-pressed={on} title={t('Das Aufgabenmodell formuliert die Beschreibung aus')} onClick={() => useAi.setState({ imageEnhance: !on })}>
      <Sparkles size={14} />
      <span>{t('Prompt verbessern')}</span>
    </button>
  );
}

/** The picture the next question edits (the last one of the chat, or one picked with "Bearbeiten"); × makes a new one. */
export function ImageRefChip({ model }: { model: AiModelInfo }) {
  const chat = useAi((s) => s.chat);
  const mask = useAi((s) => s.imageMask);
  useAi((s) => s.imageRef);
  const ref = nextImageRef(chat, model);
  const url = useAttachmentUrl(ref ?? '');
  if (!ref) return null;
  return (
    <div className="ai-attachment ai-img-ref" title={t('Die nächste Bitte bearbeitet dieses Bild')}>
      {url && <img src={url} alt="" />}
      <span className="ai-attachment-name">{mask ? t('Bearbeitet den markierten Bereich') : t('Bearbeitet dieses Bild')}</span>
      <button type="button" className="ai-attachment-remove" aria-label={t('Neues Bild statt Bearbeitung')} onClick={() => useAi.setState({ imageRef: null, imageMask: null })}>
        <X size={12} />
      </button>
    </div>
  );
}
