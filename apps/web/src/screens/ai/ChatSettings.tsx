import { useState, type KeyboardEvent } from 'react';
import { Plus, Save, Sparkles } from 'lucide-react';
import { AI_DEFAULT_EFFORTS, t, type AiChatMemoryMode, type AiEffort } from '@vault/shared';
import { useSettings } from '../../lib/settings';
import { Modal, prompt, useEdgeFade } from '../../components/ui';
import { SegmentedSetting, SelectSetting } from '../../components/settings-ui';
import { ToolGrantsSection } from './AiSettings';
import { EFFORT_NAMES } from './effort';
import { ParamsEditor, PromptField } from './fields';
import { PresetSymbol, triOptions, type Tri } from './Presets';
import { activePreset, applyPreset, chatTitle, currentModel, currentPresetValues, presetChanged, savePreset, setChatModel, setDraftSettings, updateChat, updatePreset, useAi } from './store';

type Tab = 'general' | 'params' | 'tools';

const toTri = (v: boolean | null | undefined): Tri => (v === true ? 'on' : v === false ? 'off' : 'default');
const fromTri = (v: Tri): boolean | null => (v === 'on' ? true : v === 'off' ? false : null);

/**
 * Settings of the open chat, or of the next one before it exists (2.21: built like the folder settings – tabs, rows,
 * the choices of the input; the preset it uses at the top, with "geändert" once it left it).
 */
export function ChatSettingsDialog({ onClose, onPresets }: { onClose: () => void; onPresets: (presetId?: string) => void }) {
  const chat = useAi((s) => s.chat);
  const draft = useAi((s) => s.draftSettings);
  const config = useAi((s) => s.config);
  const think = useAi((s) => s.think);
  const effort = useAi((s) => s.effort);
  const webSearch = useAi((s) => s.webSearch);
  const preset = useAi(activePreset);
  // Re-render on the values a preset compares (model, input choices).
  useAi((s) => `${s.chat?.modelId}|${s.draftModel}|${s.chat?.systemPrompt}|${JSON.stringify(s.chat?.params)}|${JSON.stringify(s.draftSettings)}`);
  const [tab, setTab] = useState<Tab>('general');
  const memoryEnabled = useSettings((s) => s.settings.ai.memory) !== false;
  const folderMemory = useAi((s) => (s.chat?.folderId ? s.folders.find((f) => f.id === s.chat!.folderId)?.settings.memory !== false : true));
  // Fades the edge where more tabs lie (phones), like the other dialogs with tabs.
  const tabs = useEdgeFade<HTMLDivElement>();
  const value = chat ?? draft;
  const models = (config?.models ?? []).filter((m) => m.kind !== 'image');
  const modelId = currentModel();
  const model = models.find((m) => m.id === modelId);
  const levels: AiEffort[] = model?.efforts?.length ? model.efforts : AI_DEFAULT_EFFORTS;
  // `true` only once saved (W-16); the draft of a new chat is kept locally.
  const change = async (patch: { systemPrompt?: string; params?: Partial<typeof value.params> }): Promise<boolean> => {
    if (!chat) {
      setDraftSettings(patch);
      return true;
    }
    return (await updateChat(chat.id, patch)) !== null;
  };
  const changed = !!preset && presetChanged(preset);
  const names: [Tab, string][] = [
    ['general', t('Allgemein')],
    ['params', t('Parameter')],
    ...(chat && !chat.temporary ? ([['tools', t('Werkzeuge & Freigaben')]] as [Tab, string][]) : []),
  ];
  // A tab cut off at the edge scrolls fully into view when chosen.
  const pick = (k: Tab) => {
    setTab(k);
    requestAnimationFrame(() => tabs.current?.querySelector(`[data-tab="${k}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  // Arrow keys move between the tabs (like the other dialogs with tabs).
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = names.findIndex(([k]) => k === tab);
    const next = names[(i + (e.key === 'ArrowRight' ? 1 : names.length - 1)) % names.length][0];
    pick(next);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus());
  };
  const saveAsNew = async () => {
    const name = await prompt({ title: t('Als neues Preset speichern'), label: t('Name'), placeholder: t('z. B. Kurz & knapp'), okLabel: t('Speichern'), maxLength: 100 });
    if (name?.trim()) await savePreset({ name: name.trim() });
  };
  return (
    <Modal
      title={t('Chat-Einstellungen')}
      onClose={onClose}
      size="lg"
      className="ai-settings-dialog ai-chat-settings"
      footer={
        <>
          <button className="btn" onClick={() => void saveAsNew()}>
            <Plus size={14} /> {t('Als neues Preset …')}
          </button>
          <button className="btn ghost" title={t('Prompt, Parameter und die Auswahl im Eingabefeld auf deine Einstellungen')} onClick={() => void applyPreset(null)}>
            {t('Zurücksetzen')}
          </button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <p className="setting-desc ai-dialog-intro">
          {chat
            ? t('Gilt nur für „{title}“. Leere Felder übernehmen deine Einstellungen bzw. die des Modells.', { title: chatTitle(chat) })
            : t('Gilt für den neuen Chat, sobald du die erste Nachricht sendest. Leere Felder übernehmen deine Einstellungen bzw. die des Modells.')}
        </p>
        <div className="ai-preset-bar">
          {preset ? <PresetSymbol preset={preset} /> : <Sparkles size={15} className="faint" />}
          <span className="ai-preset-bar-name" title={preset?.description || undefined}>
            {preset ? t('Preset „{name}“', { name: preset.name }) : t('Kein Preset')}
          </span>
          {changed && <span className="badge warn">{t('geändert')}</span>}
          <span className="spacer" />
          {preset && changed && (
            <button className="btn small ghost" title={t('Preset aktualisieren')} onClick={() => void updatePreset(preset.id, currentPresetValues())}>
              <Save size={13} /> {t('Aktualisieren')}
            </button>
          )}
          <button className="btn small ghost" onClick={() => onPresets(preset?.id)}>
            {preset ? t('Bearbeiten …') : t('Presets …')}
          </button>
        </div>
        <div className="tabs" ref={tabs} role="tablist" aria-label={t('Chat-Einstellungen')} onKeyDown={onTabKey}>
          {names.map(([k, label]) => (
            <button key={k} type="button" role="tab" data-tab={k} aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} className={tab === k ? 'active' : ''} onClick={() => pick(k)}>
              {label}
            </button>
          ))}
        </div>
        {tab === 'general' && (
          <div role="tabpanel" aria-label={t('Allgemein')}>
            <SelectSetting
              name={t('Modell')}
              desc={t('Wie die Auswahl oben links.')}
              value={modelId ?? ''}
              options={models.map((m): [string, string] => [m.id, m.name])}
              onChange={(id) => (chat ? void setChatModel(chat.id, id) : useAi.setState({ draftModel: id }))}
            />
            {(model?.thinking || !!model?.efforts?.length) && (
              <>
                <SegmentedSetting name={t('Nachdenken')} desc={t('Gilt für Modelle, die nachdenken können.')} value={toTri(think)} options={triOptions()} onChange={(v) => useAi.setState({ think: fromTri(v) })} />
                <SelectSetting name={t('Gründlichkeit')} value={effort ?? ''} options={[['', t('Standard')], ...levels.map((l): [string, string] => [l, t(EFFORT_NAMES[l])])]} onChange={(v) => useAi.setState({ effort: (v || null) as AiEffort | null })} />
              </>
            )}
            {config?.webSearch && (
              <SegmentedSetting
                name={t('Websuche')}
                desc={t('Im Eingabefeld bleibt es je Frage umschaltbar.')}
                value={webSearch ? 'on' : 'off'}
                options={[
                  { value: 'on', label: t('An') },
                  { value: 'off', label: t('Aus') },
                ]}
                onChange={(v) => useAi.setState({ webSearch: v === 'on' })}
              />
            )}
            <PromptField name={t('System-Prompt')} value={value.systemPrompt} placeholder={t('z. B. Du bist ein geduldiger Mathe-Tutor.')} onChange={(systemPrompt) => change({ systemPrompt })} />
            {/* 2.32 (C): the memory in this chat; "Wie Ordner" follows the folder's switch live. */}
            {chat && !chat.temporary && config?.memory && (
              <SegmentedSetting
                name={t('Gedächtnis')}
                desc={memoryEnabled ? t('Aus: Dieser Chat liest dein Gedächtnis nicht und lernt nichts daraus.') : t('Dein Gedächtnis ist in den KI-Einstellungen ausgeschaltet.')}
                value={chat.memory ?? 'inherit'}
                options={[
                  { value: 'inherit', label: chat.folderId ? t('Wie Ordner ({state})', { state: folderMemory ? t('an') : t('aus') }) : t('Standard (an)') },
                  { value: 'on', label: t('An') },
                  { value: 'off', label: t('Aus') },
                ]}
                onChange={(memory) => void updateChat(chat.id, { memory: memory as AiChatMemoryMode })}
              />
            )}
          </div>
        )}
        {tab === 'params' && (
          <div role="tabpanel" aria-label={t('Parameter')}>
            <ParamsEditor value={value.params} onChange={(params) => change({ params })} />
          </div>
        )}
        {tab === 'tools' && chat && !chat.temporary && (
          <div role="tabpanel" aria-label={t('Werkzeuge & Freigaben')}>
            <ToolGrantsSection chatId={chat.id} />
          </div>
        )}
      </div>
    </Modal>
  );
}
