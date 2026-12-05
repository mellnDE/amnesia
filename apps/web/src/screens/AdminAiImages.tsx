import { useEffect, useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { t, type AiComfyWorkflowDTO, type AiConnectionDTO, type AiImageParams, type AiModelDTO, type AiModelPatch } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { confirm, Modal } from '../components/ui';
import { SelectSetting, SettingItem, SettingsHeading, TextSetting } from '../components/settings-ui';
import { qualityName } from './ai/images/ImageHost';
import { OptionalNumber } from './ai/fields';

/** A JSON object in a text field: kept while it does not parse, saved when it does (blur). */
function JsonField({ name, desc, value, onSave, rows = 6 }: { name: string; desc?: string; value: unknown; onSave: (v: Record<string, unknown>) => Promise<unknown>; rows?: number }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(JSON.stringify(value ?? {}, null, 2)), [JSON.stringify(value)]);
  const save = async () => {
    let v: unknown;
    try {
      v = JSON.parse(text || '{}');
    } catch {
      setError(t('Kein gültiges JSON'));
      return;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      setError(t('Erwartet ein JSON-Objekt'));
      return;
    }
    setError(null);
    await onSave(v as Record<string, unknown>).catch((e) => setError((e as Error).message));
  };
  return (
    <SettingItem name={name} desc={desc} wide>
      <textarea className="input mono ai-json" rows={rows} value={text} spellCheck={false} aria-label={name} onChange={(e) => setText(e.target.value)} onBlur={() => void save()} />
      {error && <p className="hint ai-test-warning">{error}</p>}
    </SettingItem>
  );
}

/**
 * The image settings of a model in the admin's model dialog (2.17.0): defaults of new pictures (only what the model
 * can), its capabilities as known (catalogue, provider) with the admin's corrections, and extra fields for every request.
 */
export function ImageModelSection({ model, onPatch }: { model: AiModelDTO; onPatch: (p: AiModelPatch) => Promise<boolean> }) {
  const caps = model.imageCaps;
  const cfg = model.image ?? {};
  const defaults: AiImageParams = cfg.defaults ?? {};
  const setDefault = (patch: AiImageParams) => {
    const next = { ...defaults, ...patch };
    for (const k of Object.keys(next) as (keyof AiImageParams)[]) if (next[k] === undefined || next[k] === '') delete next[k];
    return onPatch({ image: { defaults: next } });
  };
  if (!caps) return null;
  const minSide = caps.minSide ?? 256;
  const maxSide = caps.maxSide ?? 2048;
  const sideStep = caps.step ?? 16;
  /** "1000 x 1000" → "1008x1008": each side clamped to the model's range and rounded to its step; null when unreadable. */
  const freeSize = (v: string): string | null => {
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(v.trim());
    if (!m) return null;
    const side = (n: number) => Math.min(maxSide, Math.max(minSide, Math.round(n / sideStep) * sideStep));
    return `${side(Number(m[1]))}x${side(Number(m[2]))}`;
  };
  const sizes = caps.size === 'aspect' ? (caps.aspects ?? []) : caps.size === 'list' ? (caps.sizes ?? []) : [];
  return (
    <>
      <SettingsHeading>{t('Standardwerte neuer Bilder')}</SettingsHeading>
      <p className="setting-desc">{t('Gelten, solange der Benutzer im Eingabefeld nichts anderes wählt. Leer = Standard des Dienstes.')}</p>
      {sizes.length > 0 && (
        <SelectSetting
          name={caps.size === 'aspect' ? t('Format') : t('Größe')}
          value={(caps.size === 'aspect' ? defaults.aspect : defaults.size) ?? ''}
          options={[['', t('Standard')], ...sizes.map((x): [string, string] => [x, x])]}
          onChange={(v) => void setDefault(caps.size === 'aspect' ? { aspect: v || undefined } : { size: v || undefined })}
        />
      )}
      {caps.size === 'free' && (
        <TextSetting
          name={t('Größe')}
          desc={t('Breite×Höhe, z. B. 1024x1024 ({min}–{max} px, Vielfaches von {step})', { min: minSide, max: maxSide, step: sideStep })}
          value={defaults.size ?? ''}
          placeholder="1024x1024"
          validate={(v) => !v.trim() || freeSize(v) !== null}
          onChange={(v) => {
            const size = v.trim() ? freeSize(v) : '';
            // Nothing new after clamping: the field shows the stored value again.
            if (size === (defaults.size ?? '')) return false;
            return setDefault({ size: size || undefined });
          }}
        />
      )}
      {caps.qualities && (
        <SelectSetting
          name={t('Qualität')}
          value={defaults.quality ?? ''}
          options={[['', t('Standard')], ...caps.qualities.map((q): [string, string] => [q, qualityName(q)])]}
          onChange={(v) => void setDefault({ quality: v || undefined })}
        />
      )}
      {caps.steps && (
        <OptionalNumber name={t('Schritte')} desc={`${caps.steps[0]}–${caps.steps[1]}`} value={defaults.steps ?? null} min={caps.steps[0]} max={caps.steps[1]} onChange={(v) => setDefault({ steps: v ?? undefined })} />
      )}
      {caps.guidance && (
        <OptionalNumber
          name={t('CFG / Guidance')}
          desc={`${caps.guidance[0]}–${caps.guidance[1]}`}
          value={defaults.guidance ?? null}
          min={caps.guidance[0]}
          max={caps.guidance[1]}
          step={0.1}
          onChange={(v) => setDefault({ guidance: v ?? undefined })}
        />
      )}
      {caps.samplers && (
        <SelectSetting name={t('Sampler')} value={defaults.sampler ?? ''} options={[['', t('Standard')], ...caps.samplers.map((x): [string, string] => [x, x])]} onChange={(v) => void setDefault({ sampler: v || undefined })} />
      )}
      {caps.negative && (
        <TextSetting name={t('Negativ-Prompt')} wide value={defaults.negative ?? ''} placeholder={t('z. B. unscharf, Wasserzeichen, Text')} onChange={(v) => setDefault({ negative: v.trim() || undefined })} />
      )}
      {caps.styles && (
        <SelectSetting name={t('Stil')} value={defaults.style ?? ''} options={[['', t('Ohne')], ...caps.styles.map((x): [string, string] => [x, x])]} onChange={(v) => void setDefault({ style: v || undefined })} />
      )}
      {caps.formats && caps.formats.length > 1 && (
        <SelectSetting
          name={t('Dateiformat')}
          value={defaults.format ?? ''}
          options={[['', t('Standard')], ...caps.formats.map((x): [string, string] => [x, x.toUpperCase()])]}
          onChange={(v) => void setDefault({ format: (v || undefined) as AiImageParams['format'] })}
        />
      )}
      <SettingsHeading>{t('Fortgeschritten')}</SettingsHeading>
      <JsonField
        name={t('Fähigkeiten korrigieren')}
        desc={t('Nur was abweicht, z. B. {"maxN": 4} oder {"mask": false}. Erkannt: {caps}', { caps: [caps.size === 'aspect' ? t('Seitenverhältnisse') : caps.size === 'list' ? t('feste Größen') : t('freie Größe'), caps.edit && t('bearbeitet'), caps.mask && t('Maske'), t('max. {n}', { n: caps.maxN })].filter(Boolean).join(', ') })}
        value={cfg.caps ?? {}}
        onSave={(v) => onPatch({ image: { caps: v } })}
        rows={4}
      />
      <JsonField
        name={t('Zusatzfelder jeder Anfrage')}
        desc={
          model.connectionType === 'chatgpt'
            ? t('Beim ChatGPT-Abo: {"chatModel": "…"} wählt das Chat-Modell, das das Bildwerkzeug aufruft.')
            : model.connectionType === 'comfyui'
              ? t('Bei ComfyUI: Werte für die Platzhalter eines Workflows oder Knoten-Eingaben wie {"3": {"inputs": {"denoise": 0.8}}}.')
              : t('Werden mit jeder Anfrage geschickt (die Felder oben haben Vorrang), z. B. {"enable_safety_checker": false}.')
        }
        value={cfg.extra ?? {}}
        onSave={(v) => onPatch({ image: { extra: v } })}
        rows={4}
      />
    </>
  );
}

/** ComfyUI workflows of a connection (API format with placeholders); each one is an image model. */
export function WorkflowsDialog({ connection, onClose, onChanged }: { connection: AiConnectionDTO; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<AiComfyWorkflowDTO[] | null>(null);
  const [name, setName] = useState('');
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = () => api.aiWorkflows(connection.id).then(setList).catch(toastError);
  useEffect(() => {
    void load();
  }, []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    let wf: unknown;
    try {
      wf = JSON.parse(json);
    } catch {
      toastError(new Error(t('Kein gültiges JSON')));
      return;
    }
    setBusy(true);
    try {
      const r = await api.addAiWorkflow(connection.id, name.trim() || t('Workflow'), wf as Record<string, unknown>);
      toast(t('Workflow „{name}“ hinzugefügt – aktiviere das Modell unter „Modelle“', { name: r.workflow.name }), 'success');
      setName('');
      setJson('');
      await load();
      onChanged();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t('Workflows von „{name}“', { name: connection.name })} onClose={onClose} wide footer={<button className="btn primary" onClick={onClose}>{t('Fertig')}</button>}>
      <div className="modal-body">
        <p className="setting-desc">
          {t('In ComfyUI: Workflow → Export (API). Platzhalter in Texten oder Werten werden ersetzt: {list}. Pflicht ist {required}.', {
            list: '{{prompt}} {{negative}} {{width}} {{height}} {{seed}} {{steps}} {{cfg}} {{sampler}} {{scheduler}} {{denoise}} {{batch}} {{image}} {{mask}}',
            required: '{{prompt}}',
          })}
        </p>
        {list && list.length > 0 && (
          <ul className="ai-workflows">
            {list.map((w) => (
              <li key={w.id}>
                <strong>{w.name}</strong>
                <span className="faint">{w.placeholders.map((p) => `{{${p}}}`).join(' ')}</span>
                <button
                  className="icon-btn"
                  aria-label={t('{name} löschen', { name: w.name })}
                  onClick={async () => {
                    if (!(await confirm({ title: t('Workflow löschen?'), message: t('Das zugehörige Bildmodell verschwindet mit.'), okLabel: t('Löschen'), danger: true }))) return;
                    try {
                      await api.deleteAiWorkflow(connection.id, w.id);
                      await load();
                      onChanged();
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="ai-workflow-add" onSubmit={add}>
          <div className="field">
            <label htmlFor="aiw-name">{t('Name')}</label>
            <input id="aiw-name" className="input" maxLength={80} value={name} placeholder={t('z. B. Flux mit LoRA')} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="aiw-json">{t('Workflow (API-JSON)')}</label>
            <textarea id="aiw-json" className="input mono ai-json" rows={8} value={json} spellCheck={false} placeholder='{"3": {"class_type": "KSampler", "inputs": {…}}, …}' onChange={(e) => setJson(e.target.value)} />
          </div>
          <div className="row" style={{ gap: 8 }}>
            <input
              ref={file}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                setJson(await f.text());
                if (!name) setName(f.name.replace(/\.json$/i, ''));
              }}
            />
            <button type="button" className="btn small" onClick={() => file.current?.click()}>
              <Upload size={14} /> {t('Datei wählen')}
            </button>
            <button type="submit" className="btn small primary" disabled={busy || !json.trim()}>
              {t('Workflow hinzufügen')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
