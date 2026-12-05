import { useEffect, useState } from 'react';
import { AlertTriangle, Bot, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { AI_HELPER_COLORS, AI_HELPER_LIMITS, AI_HELPER_NAME, t, type AiClientConfig, type AiHelperColor, type AiHelperDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { updateSettings, useSettings } from '../../lib/settings';
import { confirm, EmptyState, Modal, Skeleton } from '../../components/ui';
import { NumberSetting, SegmentedSetting, SettingsHeading } from '../../components/settings-ui';
import { IconPicker } from '../../components/IconPicker';
import { loadAiHelpers, useAiHelpers } from './helpers';
import { HelperIcon, helperTone } from './HelperIcon';

/** The icons offered at once (2.32, F-17); "…" opens the search of all icons, as for vaults. `bot` is the default. */
const HELPER_QUICK_ICONS = ['bot', 'palette', 'code', 'search', 'sparkles', 'brain', 'pen-tool', 'image', 'languages', 'calculator', 'graduation-cap', 'flask-conical'];
/** The tones in the order of the row (teal, the default, first). */
const HELPER_TONES: AiHelperColor[] = ['teal', ...AI_HELPER_COLORS.filter((c) => c !== 'teal')];
const toneName = (c: AiHelperColor) =>
  ({ violet: t('Violett'), blue: t('Blau'), teal: t('Türkis'), green: t('Grün'), amber: t('Gelb'), orange: t('Orange'), red: t('Rot'), pink: t('Pink'), gray: t('Grau') })[c];

/**
 * Einstellungen › Ask AI › Helfer (2.32, F): the user's helper profiles – name, model (only those the user may use),
 * strengths, own instructions – and how many rounds one helper may take.
 */
export function HelpersPage({ config }: { config: AiClientConfig | null }) {
  const { helpers, loaded } = useAiHelpers();
  const turns = useSettings((s) => s.settings.ai.helperTurns);
  const card = useSettings((s) => s.settings.ai.helperCard ?? 'full');
  const [editing, setEditing] = useState<AiHelperDTO | 'new' | null>(null);
  useEffect(() => {
    void loadAiHelpers(true);
  }, []);
  const models = (config?.models ?? []).filter((m) => m.kind !== 'image');
  const chatModel = models.find((m) => m.isDefault) ?? models[0];
  const remove = async (h: AiHelperDTO) => {
    if (!(await confirm({ title: t('Helfer „{name}“ löschen?', { name: h.name }), message: t('Chats, die ihn schon genutzt haben, behalten seine Schritte.'), okLabel: t('Löschen'), danger: true }))) return;
    try {
      await api.deleteAiHelper(h.id);
      await loadAiHelpers(true);
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="ai-helpers">
      <div className="ai-helpers-head">
        <SettingsHeading>{t('Helfer')}</SettingsHeading>
        <button className="btn small primary" onClick={() => setEditing('new')} disabled={helpers.length >= AI_HELPER_LIMITS.profiles || !models.length}>
          <Plus size={14} /> {t('Neuer Helfer')}
        </button>
      </div>
      <p className="hint ai-helpers-intro">{t('Das Chat-Modell sieht Name und Stärken deiner Helfer und gibt passende Teilaufgaben an sie ab – oder du rufst einen mit @Name. Ein Helfer nutzt dieselben Werkzeuge wie der Chat und fragt bei fehlender Freigabe selbst. Er sieht den Chat und dein Gedächtnis nicht.')}</p>
      {!loaded ? (
        <Skeleton count={2} height={56} />
      ) : !helpers.length ? (
        <EmptyState compact icon={<Bot size={22} />} title={t('Noch keine Helfer')} hint={t('Leg z. B. einen „Coder“ mit einem Code-Modell oder einen schnellen „Rechercheur“ an.')} />
      ) : (
        <ul className="ai-helper-list">
          {helpers.map((h) => {
            const model = models.find((m) => m.id === h.modelId);
            // Ollama loads one model at a time on a small GPU: switching between the chat's and the helper's costs time.
            const swap = model && chatModel && model.provider === 'ollama' && chatModel.provider === 'ollama' && model.id !== chatModel.id;
            return (
              <li key={h.id} className={`ai-helper ${helperTone(h.color)}`} data-usable={h.usable || undefined}>
                <span className="ai-helper-icon">
                  <HelperIcon icon={h.icon} size={16} />
                </span>
                <div className="ai-helper-main">
                  <div className="ai-helper-name">
                    {h.name} <span className="ai-helper-model">{h.modelName ?? t('Modell gelöscht')}</span>
                  </div>
                  <div className="ai-helper-desc">{h.description}</div>
                  {!h.usable && (
                    <div className="ai-helper-warn">
                      <AlertTriangle size={13} /> {t('Sein Modell steht dir nicht (mehr) zur Verfügung – der Helfer wird nicht angeboten.')}
                    </div>
                  )}
                  {h.usable && swap && (
                    <div className="ai-helper-note">
                      <AlertTriangle size={13} /> {t('Läuft neben „{model}“ auf Ollama: Passen nicht beide in den Grafikspeicher, kostet jeder Wechsel Ladezeit.', { model: chatModel.name })}
                    </div>
                  )}
                </div>
                <button className="icon-btn" aria-label={t('{name} bearbeiten', { name: h.name })} onClick={() => setEditing(h)}>
                  <Pencil size={14} />
                </button>
                <button className="icon-btn" aria-label={t('{name} löschen', { name: h.name })} onClick={() => void remove(h)}>
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <NumberSetting
        name={t('Höchstens Runden je Helfer')}
        desc={t('Wie oft ein Helfer sein Modell pro Auftrag aufrufen darf (Werkzeug-Runden). Pro Antwort höchstens {n} Helfer-Aufrufe, nacheinander.', { n: AI_HELPER_LIMITS.callsPerAnswer })}
        value={turns}
        min={1}
        max={AI_HELPER_LIMITS.turnsMax}
        onChange={(helperTurns) => updateSettings({ ai: { helperTurns } })}
      />
      <SegmentedSetting
        name={t('Karte zum Helfer')}
        desc={t('Erscheint, wenn du auf den Namen eines Helfers zeigst – in deiner Frage, an seinem Schritt und neben dem @-Menü.')}
        value={card}
        options={[
          { value: 'full', label: t('Voll') },
          { value: 'compact', label: t('Kompakt') },
          { value: 'off', label: t('Aus') },
        ]}
        onChange={(helperCard) => updateSettings({ ai: { helperCard } })}
      />
      {editing && <HelperEditor helper={editing === 'new' ? null : editing} models={models} taken={helpers.filter((h) => editing === 'new' || h.id !== editing.id).map((h) => h.name.toLocaleLowerCase())} onClose={() => setEditing(null)} />}
    </div>
  );
}

function HelperEditor({ helper, models, taken, onClose }: { helper: AiHelperDTO | null; models: AiClientConfig['models']; taken: string[]; onClose: () => void }) {
  const [name, setName] = useState(helper?.name ?? '');
  const [modelId, setModelId] = useState(helper?.modelId ?? models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? '');
  const [description, setDescription] = useState(helper?.description ?? '');
  const [instructions, setInstructions] = useState(helper?.instructions ?? '');
  const [icon, setIcon] = useState<string | null>(helper?.icon ?? null);
  const [color, setColor] = useState<AiHelperColor | null>(helper?.color ?? null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const shownIcon = icon ?? 'bot';
  const shownColor = color ?? 'teal';
  const badName = !!name.trim() && !AI_HELPER_NAME.test(name.trim());
  const dup = taken.includes(name.trim().toLocaleLowerCase());
  const ok = !!name.trim() && !badName && !dup && !!modelId && !!description.trim();
  const dirty = helper
    ? name !== helper.name || modelId !== helper.modelId || description !== helper.description || instructions !== helper.instructions || icon !== helper.icon || color !== helper.color
    : !!(name.trim() || description.trim() || instructions.trim() || icon || color);
  // A model that is gone stays selectable as it is (saving other fields keeps it), but is shown as such.
  const known = models.some((m) => m.id === modelId);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    try {
      const input = { name: name.trim(), modelId, description: description.trim(), instructions, icon, color };
      if (helper) await api.updateAiHelper(helper.id, input);
      else await api.addAiHelper(input);
      await loadAiHelpers(true);
      onClose();
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={helper ? t('Helfer bearbeiten') : t('Neuer Helfer')}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button type="submit" form="ai-helper-form" className="btn primary" disabled={!ok || busy}>
            {helper ? t('Speichern') : t('Anlegen')}
          </button>
        </>
      }
    >
      <form id="ai-helper-form" className={`modal-body ai-helper-editor ${helperTone(color)}`} onSubmit={submit}>
        <div className="field">
          <label htmlFor="ai-helper-name">{t('Name')}</label>
          <input id="ai-helper-name" className="input" autoFocus value={name} maxLength={AI_HELPER_LIMITS.nameMax} placeholder={t('z. B. Coder, Rechercheur, Lektor')} aria-invalid={badName || dup || undefined} onChange={(e) => setName(e.target.value)} />
          {badName ? <span className="hint warn">{t('Ein Wort ohne Leerzeichen: Buchstaben, Ziffern, - und _.')}</span> : dup ? <span className="hint warn">{t('Den Namen hat schon ein anderer Helfer.')}</span> : <span className="hint">{t('So rufst du ihn im Chat: @Name.')}</span>}
        </div>
        <div className="field">
          <span className="field-label" id="ai-helper-icon-label">
            {t('Symbol')}
          </span>
          <div className="icon-picker" role="group" aria-labelledby="ai-helper-icon-label">
            {[...HELPER_QUICK_ICONS, ...(HELPER_QUICK_ICONS.includes(shownIcon) ? [] : [shownIcon])].map((id) => (
              <button key={id} type="button" className="icon-picker-item" aria-pressed={shownIcon === id} title={id} aria-label={id === 'bot' ? t('Roboter (Standard)') : id} onClick={() => setIcon(id === 'bot' ? null : id)}>
                <HelperIcon icon={id} size={18} />
              </button>
            ))}
            <button type="button" className="icon-picker-item icon-picker-more" title={t('Weitere Symbole …')} aria-label={t('Weitere Symbole')} onClick={() => setPicker(true)}>
              <Ellipsis size={18} />
            </button>
          </div>
          {picker && (
            <IconPicker
              value={icon}
              onClose={() => setPicker(false)}
              onPick={(id) => {
                setIcon(id === 'bot' ? null : id);
                setPicker(false);
              }}
            />
          )}
        </div>
        <div className="field">
          <span className="field-label" id="ai-helper-color-label">
            {t('Farbe')}
          </span>
          <div className="ai-helper-swatches" role="group" aria-labelledby="ai-helper-color-label">
            {HELPER_TONES.map((c) => (
              <button
                key={c}
                type="button"
                className={`ai-helper-swatch ${helperTone(c)}`}
                aria-pressed={shownColor === c}
                title={c === 'teal' ? t('{name} (Standard)', { name: toneName(c) }) : toneName(c)}
                aria-label={c === 'teal' ? t('{name} (Standard)', { name: toneName(c) }) : toneName(c)}
                onClick={() => setColor(c === 'teal' ? null : c)}
              />
            ))}
          </div>
          <span className="hint ai-helper-look">
            {t('So sieht er aus:')}{' '}
            <span className={`ai-mention ${helperTone(color)}`}>
              <HelperIcon icon={icon} size={13} />
              {name.trim() || t('Name')}
            </span>
          </span>
        </div>
        <div className="field">
          <label htmlFor="ai-helper-model">{t('Modell')}</label>
          <select id="ai-helper-model" className="input" value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {!known && modelId && <option value={modelId}>{helper?.modelName ?? t('Modell gelöscht')} ({t('nicht verfügbar')})</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <span className="hint">{t('Nur Modelle, die du verwenden darfst.')}</span>
        </div>
        <div className="field">
          <label htmlFor="ai-helper-desc">{t('Stärken')}</label>
          <textarea id="ai-helper-desc" className="input" rows={2} value={description} maxLength={AI_HELPER_LIMITS.descriptionMax} placeholder={t('z. B. Schreibt und prüft Python, Shell und YAML.')} onChange={(e) => setDescription(e.target.value)} />
          <span className="hint">{t('Danach wählt das Chat-Modell den Helfer aus.')}</span>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="ai-helper-instr">
            {t('Eigene Anweisungen')} <span className="label-name faint">{t('(optional)')}</span>
          </label>
          <textarea id="ai-helper-instr" className="input" rows={4} value={instructions} maxLength={AI_HELPER_LIMITS.instructionsMax} placeholder={t('z. B. Antworte nur mit Code und einer kurzen Erklärung.')} onChange={(e) => setInstructions(e.target.value)} />
        </div>
      </form>
    </Modal>
  );
}
