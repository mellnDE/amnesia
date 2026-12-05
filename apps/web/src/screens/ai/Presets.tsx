import { useEffect, useRef, useState } from 'react';
import { Check, CircleOff, Copy, GripVertical, Pencil, Plus, Save, Settings2, Sparkles, Star, Trash2 } from 'lucide-react';
import { AI_DEFAULT_EFFORTS, AI_PRESET_DESCRIPTION_MAX, AI_PRESET_SYMBOL_MAX, t, type AiEffort, type AiPresetDTO, type AiPresetInput } from '@vault/shared';
import { EmptyState, Modal, prompt } from '../../components/ui';
import { SegmentedSetting, SelectSetting, SettingsHeading } from '../../components/settings-ui';
import { usePopover } from '../../lib/use-popover';
import { EFFORT_NAMES } from './effort';
import { ParamsEditor, PromptField } from './fields';
import { moveIndex, useReorder } from '../../lib/reorder';
import { activePreset, applyPreset, currentPresetValues, deletePreset, reorderPresets, savePreset, updatePreset, useAi } from './store';

/** Standard / on / off of a choice that may stay unset (thinking, web search). */
export type Tri = 'default' | 'on' | 'off';
export const triOptions = (): { value: Tri; label: string }[] => [
  { value: 'default', label: t('Standard') },
  { value: 'on', label: t('An') },
  { value: 'off', label: t('Aus') },
];

/** The symbol of a preset (an emoji or letters), else the sparkles. */
export function PresetSymbol({ preset }: { preset: Pick<AiPresetDTO, 'symbol'> }) {
  return preset.symbol ? (
    <span className="ai-preset-symbol" aria-hidden>
      {preset.symbol}
    </span>
  ) : (
    <span className="ai-preset-symbol is-empty" aria-hidden>
      <Sparkles size={13} />
    </span>
  );
}

/** One line about what a preset sets (when it has no description of its own). */
export function presetSummary(p: AiPresetDTO, modelName: (id: string) => string | undefined): string {
  return (
    [
      p.modelId && modelName(p.modelId),
      p.think === true && t('Nachdenken an'),
      p.think === false && t('Nachdenken aus'),
      p.effort && t(EFFORT_NAMES[p.effort]),
      p.webSearch === true && t('Websuche'),
      p.params.temperature !== null && p.params.temperature !== undefined && t('Temperatur {v}', { v: p.params.temperature }),
      p.systemPrompt && p.systemPrompt.slice(0, 60),
    ]
      .filter(Boolean)
      .join(' · ') || t('Ohne Vorgaben')
  );
}

/**
 * The presets button in the header (2.21): a popover with each preset's symbol, name and line, a check at the one in
 * use, a pencil to edit it and a star at the default; "Kein Preset", update from the chat, save as new, manage.
 */
export function PresetButton({ onManage }: { onManage: (presetId?: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const presets = useAi((s) => s.presets);
  const active = useAi(activePreset);
  const models = useAi((s) => s.config?.models);
  const name = (id: string) => models?.find((m) => m.id === id)?.name;
  usePopover(box, open, () => setOpen(false), { ignore: '.modal' });
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"], [role="menuitemradio"]')?.focus();
  }, [open]);
  const pick = (p: AiPresetDTO | null) => {
    setOpen(false);
    void applyPreset(p);
  };
  // ↑/↓ between the rows (a menu, not a tab stop per row).
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('.ai-preset-row') ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
  };
  return (
    <div className="ai-preset-pop-anchor" ref={box}>
      <button className={`icon-btn ${active ? 'active' : ''}`} title={active ? t('Preset: {name}', { name: active.name }) : t('Presets')} aria-label={t('Presets')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Sparkles size={17} />
      </button>
      {open && (
        <div className="ai-preset-pop" role="menu" aria-label={t('Presets')} ref={list} onKeyDown={onKey}>
          {presets.length > 0 && <div className="ai-preset-pop-head">{t('Presets')}</div>}
          {presets.map((p) => (
            <div key={p.id} className="ai-preset-row-wrap">
              <button type="button" className="ai-preset-row" role="menuitemradio" aria-checked={active?.id === p.id} onClick={() => pick(p)}>
                <PresetSymbol preset={p} />
                <span className="ai-preset-row-text">
                  <b>
                    {p.name}
                    {p.isDefault && <Star size={11} className="ai-preset-star" aria-label={t('Standard für neue Chats')} />}
                  </b>
                  <span>{p.description || presetSummary(p, name)}</span>
                </span>
                {active?.id === p.id && <Check size={15} className="ai-preset-check" />}
              </button>
              <button
                type="button"
                className="icon-btn small ai-preset-edit"
                title={t('Bearbeiten')}
                aria-label={t('„{name}“ bearbeiten', { name: p.name })}
                tabIndex={-1}
                onClick={() => {
                  setOpen(false);
                  onManage(p.id);
                }}
              >
                <Pencil size={13} />
              </button>
            </div>
          ))}
          <button type="button" className="ai-preset-row" role="menuitemradio" aria-checked={!active} onClick={() => pick(null)}>
            <span className="ai-preset-symbol is-empty" aria-hidden>
              <CircleOff size={13} />
            </span>
            <span className="ai-preset-row-text">
              <b>{t('Kein Preset')}</b>
              <span>{t('Deine Grundeinstellungen')}</span>
            </span>
            {!active && <Check size={15} className="ai-preset-check" />}
          </button>
          <hr />
          {active && (
            <button
              type="button"
              className="ai-preset-row is-action"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void updatePreset(active.id, currentPresetValues());
              }}
            >
              <Save size={14} />
              <span>{t('„{name}“ mit diesem Chat aktualisieren', { name: active.name })}</span>
            </button>
          )}
          <button
            type="button"
            className="ai-preset-row is-action"
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              const n = await prompt({ title: t('Als neues Preset speichern'), label: t('Name'), placeholder: t('z. B. Kurz & knapp'), okLabel: t('Speichern'), maxLength: 100 });
              if (n?.trim()) await savePreset({ name: n.trim() });
            }}
          >
            <Plus size={14} />
            <span>{t('Als neues Preset speichern …')}</span>
          </button>
          <button
            type="button"
            className="ai-preset-row is-action"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            <Settings2 size={14} />
            <span>{t('Presets verwalten …')}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * "Presets verwalten" (2.21): the list on the left (drag to sort), the chosen one on the right with everything a preset
 * keeps – name, symbol, description, model, thinking, level, web search, prompt, parameters – saved at once; star,
 * overwrite with the chat, duplicate, delete (with "Rückgängig").
 */
export function PresetsDialog({ onClose, initial }: { onClose: () => void; initial?: string }) {
  const presets = useAi((s) => s.presets);
  const [sel, setSel] = useState<string | undefined>(initial ?? presets[0]?.id);
  // Dragged like the vault cards (2.25.1, Paket A); Alt+↑/↓ slides the same way.
  const reorder = useReorder({ axis: 'y', onReorder: (from, to) => void reorderPresets(moveIndex(presets.map((p) => p.id), from, to)) });
  const chosen = presets.find((p) => p.id === sel) ?? presets[0];
  useEffect(() => {
    if (!presets.some((p) => p.id === sel)) setSel(presets[0]?.id);
  }, [presets, sel]);
  const create = async () => {
    const p = await savePreset({ name: t('Neues Preset'), modelId: null, systemPrompt: '', params: {}, think: null, effort: null, webSearch: null }, false);
    if (p) setSel(p.id);
  };
  return (
    <Modal
      title={t('Presets')}
      onClose={onClose}
      className="ai-presets-dialog"
      wide
      footer={
        <>
          <span className="setting-desc">{t('Änderungen werden sofort gespeichert. Chats, die ein Preset nutzen, behalten ihre Werte, bis du es dort neu anwendest.')}</span>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body ai-presets-body">
        <div className="ai-presets-list" role="listbox" aria-label={t('Presets')} ref={reorder.ref}>
          {presets.map((p) => (
            <div
              key={p.id}
              role="option"
              aria-selected={chosen?.id === p.id}
              tabIndex={chosen?.id === p.id ? 0 : -1}
              className={`ai-presets-item ${chosen?.id === p.id ? 'is-on' : ''}`}
              data-reorder-key={p.id}
              onClick={() => setSel(p.id)}
              onKeyDown={(e) => {
                const i = presets.indexOf(p);
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault();
                  const ids = presets.map((x) => x.id);
                  const j = i + (e.key === 'ArrowUp' ? -1 : 1);
                  if (j < 0 || j >= ids.length) return;
                  [ids[i], ids[j]] = [ids[j], ids[i]];
                  reorder.animate(() => void reorderPresets(ids));
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  const next = presets[i + (e.key === 'ArrowUp' ? -1 : 1)];
                  if (next) {
                    setSel(next.id);
                    requestAnimationFrame(() => (e.currentTarget.parentElement?.querySelector(`[data-id="${next.id}"]`) as HTMLElement | null)?.focus());
                  }
                }
              }}
              data-id={p.id}
            >
              <GripVertical size={13} className="ai-presets-grip" aria-hidden />
              <PresetSymbol preset={p} />
              <span className="ai-presets-item-text">
                <b>{p.name}</b>
                <span>{p.isDefault ? t('Standard für neue Chats') : p.description}</span>
              </span>
            </div>
          ))}
          <button type="button" className="btn ghost ai-presets-new" onClick={() => void create()}>
            <Plus size={14} /> {t('Neues Preset')}
          </button>
        </div>
        <div className="ai-presets-edit">{chosen ? <PresetEditor key={chosen.id} preset={chosen} onGone={(id) => setSel(presets.find((p) => p.id !== id)?.id)} onDuplicated={setSel} /> : <EmptyState compact icon={<Sparkles size={20} />} title={t('Noch keine Presets.')} hint={t('Lege eins an oder speichere die Einstellungen eines Chats als Preset.')} />}</div>
      </div>
    </Modal>
  );
}

/** A text of a preset committed on blur and Enter (name, symbol, description). */
function PresetText({ label, value, maxLength, onSave, className, required }: { label: string; value: string; maxLength: number; onSave: (v: string) => void; className?: string; required?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (v === value || (required && !v)) return setDraft(value);
    onSave(v);
  };
  return <input className={`input ${className ?? ''}`} aria-label={label} placeholder={label} value={draft} maxLength={maxLength} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function PresetEditor({ preset: p, onGone, onDuplicated }: { preset: AiPresetDTO; onGone: (id: string) => void; onDuplicated: (id: string) => void }) {
  const config = useAi((s) => s.config);
  const models = (config?.models ?? []).filter((m) => m.kind !== 'image');
  const model = models.find((m) => m.id === p.modelId);
  const levels: AiEffort[] = model?.efforts?.length ? model.efforts : AI_DEFAULT_EFFORTS;
  const save = async (patch: AiPresetInput) => (await updatePreset(p.id, patch)) !== null;
  const tri = (v: boolean | null): Tri => (v === true ? 'on' : v === false ? 'off' : 'default');
  const fromTri = (v: Tri) => (v === 'on' ? true : v === 'off' ? false : null);
  return (
    <>
      <div className="ai-presets-name">
        <PresetText label={t('Symbol')} className="ai-presets-symbol-input" value={p.symbol} maxLength={AI_PRESET_SYMBOL_MAX} onSave={(symbol) => void save({ symbol })} />
        <PresetText label={t('Name')} className="ai-presets-name-input" value={p.name} maxLength={100} required onSave={(name) => void save({ name })} />
      </div>
      <PresetText label={t('Kurzbeschreibung (steht im Menü unter dem Namen)')} value={p.description} maxLength={AI_PRESET_DESCRIPTION_MAX} onSave={(description) => void save({ description })} />
      <SettingsHeading>{t('Modell')}</SettingsHeading>
      <SelectSetting name={t('Modell')} value={p.modelId ?? ''} options={[['', t('Standard')], ...models.map((m): [string, string] => [m.id, m.name])]} onChange={(modelId) => void save({ modelId: modelId || null })} />
      <SegmentedSetting name={t('Nachdenken')} desc={t('Gilt für Modelle, die nachdenken können.')} value={tri(p.think)} options={triOptions()} onChange={(v) => void save({ think: fromTri(v) })} />
      <SelectSetting name={t('Gründlichkeit')} value={p.effort ?? ''} options={[['', t('Standard')], ...levels.map((l): [string, string] => [l, t(EFFORT_NAMES[l])])]} onChange={(v) => void save({ effort: (v || null) as AiEffort | null })} />
      {config?.webSearch && <SegmentedSetting name={t('Websuche')} value={tri(p.webSearch)} options={triOptions()} onChange={(v) => void save({ webSearch: fromTri(v) })} />}
      <PromptField name={t('System-Prompt')} value={p.systemPrompt} placeholder={t('z. B. Antworte knapp und mit Beispielen.')} onChange={(systemPrompt) => save({ systemPrompt })} />
      <SettingsHeading>{t('Parameter')}</SettingsHeading>
      <ParamsEditor value={p.params} onChange={(params) => save({ params })} />
      <div className="ai-presets-actions">
        <button className={`btn ${p.isDefault ? 'is-on' : ''}`} aria-pressed={p.isDefault} onClick={() => void save({ isDefault: !p.isDefault })}>
          <Star size={14} /> {p.isDefault ? t('Standard für neue Chats') : t('Als Standard für neue Chats')}
        </button>
        <button className="btn" title={t('Modell, Prompt, Parameter und die Auswahl im Eingabefeld des offenen Chats übernehmen')} onClick={() => void save(currentPresetValues())}>
          <Save size={14} /> {t('Mit aktuellem Chat überschreiben')}
        </button>
        <button
          className="btn"
          onClick={async () => {
            const { id: _id, isDefault: _d, ...rest } = p;
            const copy = await savePreset({ ...rest, name: t('{name} (Kopie)', { name: p.name }).slice(0, 100) }, false);
            if (copy) {
              const ids = useAi.getState().presets.map((x) => x.id).filter((id) => id !== copy.id);
              ids.splice(ids.indexOf(p.id) + 1, 0, copy.id);
              await reorderPresets(ids);
              onDuplicated(copy.id);
            }
          }}
        >
          <Copy size={14} /> {t('Duplizieren')}
        </button>
        <button
          className="btn danger"
          onClick={() => {
            onGone(p.id);
            void deletePreset(p.id);
          }}
        >
          <Trash2 size={14} /> {t('Löschen')}
        </button>
      </div>
    </>
  );
}
