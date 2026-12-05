import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { AI_EFFORTS, answerNoteMarkdown, EMPTY_AI_PARAMS, locale, t, type AiChatSummary, type AiEffort, type AiFolderSettings, type AiMessageDTO, type AiParams, type VaultDTO } from '@vault/shared';
import type { AiMcpUserServer, AiModelInfo } from '@vault/shared';
import { navigate } from '../../lib/router';
import { toast, toastError } from '../../lib/store';
import { api, IS_NATIVE } from '../../lib/connection';
import { browserTimeZone, timeZone } from '../../lib/time';
import { Modal } from '../../components/ui';
import { SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, Toggle } from '../../components/settings-ui';
import { EFFORT_NAMES } from './effort';
import { ParamsEditor, PromptField } from './fields';
import { ImportDialogHost, TagsDialogHost } from './ChatImport';
import { chatTitle, forgetIfGone, updateFolderSettings, useAi } from './store';
import { ChatSettingsDialog } from './ChatSettings';
import { PresetsDialog } from './Presets';
import { loadAiHelpers, useAiHelpers } from './helpers';

/** Stable empty list for store selectors (a new [] per call would render forever). */
const NO_SERVERS: AiMcpUserServer[] = [];

// The time of each message in the interface language and zone (2.18.2, A-5).
const labels = () => ({ you: t('Du'), assistant: t('Assistent'), locale: locale(), tz: timeZone() ?? browserTimeZone() });

const fileName = (c: { title: string }) => `${chatTitle(c).replace(/[\\/:*?"<>|#^[\]]/g, '').trim().slice(0, 80) || 'Chat'}.md`;
/** File name of one answer saved as a note (Q-76): the chat's name with " – Antwort". */
const answerFileName = (c: { title: string }) => fileName(c).replace(/\.md$/, ` – ${t('Antwort')}.md`);
/** Where "Als Notiz speichern" suggests the note: a folder named in the language of the interface ("AI/", Q-129). */
export const noteTarget = (c: { title: string }, answer: boolean) => `${t('KI')}/${answer ? answerFileName(c) : fileName(c)}`;

/** Downloads the visible conversation as Markdown. */
export async function exportChat(c: AiChatSummary) {
  try {
    const md = await api.aiChatExport(c.id, labels());
    if (IS_NATIVE) {
      await navigator.clipboard.writeText(md);
      toast(t('Chat als Markdown in die Zwischenablage kopiert'), 'success');
      return;
    }
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName(c);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (e) {
    // Deleted elsewhere (Q-124).
    if (!(await forgetIfGone(c.id, e))) toastError(e);
  }
}

/**
 * The Markdown "Als Notiz speichern" writes: the answer, or the whole chat; null when the chat was deleted elsewhere
 * meanwhile (Q-124) – then it is forgotten like after the other chat actions.
 */
export async function noteMarkdownOf(chat: AiChatSummary, message?: AiMessageDTO): Promise<string | null> {
  if (message) return answerNoteMarkdown(message);
  try {
    return await api.aiChatExport(chat.id, labels());
  } catch (e) {
    if (await forgetIfGone(chat.id, e)) return null;
    throw e;
  }
}

/* ---------------- dialogs (one at a time) ---------------- */

/** `message`: only this answer (2.18.2, Q-76), else the whole chat. */
type Dialog = { kind: 'note'; chat: AiChatSummary; message?: AiMessageDTO } | { kind: 'settings' } | { kind: 'presets'; presetId?: string } | { kind: 'folder'; folderId: string } | null;
const useDialog = create<{ dialog: Dialog }>(() => ({ dialog: null }));
const close = () => useDialog.setState({ dialog: null });

export const saveChatAsNote = (chat: AiChatSummary) => useDialog.setState({ dialog: { kind: 'note', chat } });
/** One answer as a note, in the same dialog as the chat (2.18.2, Q-76). */
export const saveAnswerAsNote = (chat: AiChatSummary, message: AiMessageDTO) => useDialog.setState({ dialog: { kind: 'note', chat, message } });
export const openChatSettings = () => useDialog.setState({ dialog: { kind: 'settings' } });
/** "Presets verwalten", on `presetId` when given (2.21: the pencil in the menu, "Bearbeiten …" in the chat settings). */
export const openPresets = (presetId?: string) => useDialog.setState({ dialog: { kind: 'presets', presetId } });
export const openFolderSettings = (folderId: string) => useDialog.setState({ dialog: { kind: 'folder', folderId } });

export function AiDialogs() {
  return (
    <>
      <AiDialog />
      {/* 2.19 (K10): import of exports and the tags of a chat, with their own state. */}
      <ImportDialogHost />
      <TagsDialogHost />
    </>
  );
}

function AiDialog() {
  const dialog = useDialog((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.kind === 'note') return <SaveNoteDialog chat={dialog.chat} message={dialog.message} />;
  if (dialog.kind === 'settings') return <ChatSettingsDialog onClose={close} onPresets={openPresets} />;
  if (dialog.kind === 'folder') return <FolderSettingsDialog folderId={dialog.folderId} />;
  return <PresetsDialog onClose={close} initial={dialog.presetId} />;
}

function SaveNoteDialog({ chat, message }: { chat: AiChatSummary; message?: AiMessageDTO }) {
  const [vaults, setVaults] = useState<VaultDTO[] | null>(null);
  const [vaultId, setVaultId] = useState('');
  const [path, setPath] = useState(() => noteTarget(chat, !!message));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api
      .vaults()
      .then((list) => {
        // Courses last (2.30, B): a note mostly belongs into a notes vault; the stable sort keeps the order otherwise.
        const writable = list.filter((v) => v.role !== 'viewer').sort((a, b) => Number(!!a.course) - Number(!!b.course));
        setVaults(writable);
        setVaultId(writable[0]?.id ?? '');
      })
      .catch(toastError);
  }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vaultId || !path.trim()) return;
    setSaving(true);
    try {
      const md = await noteMarkdownOf(chat, message);
      if (md === null) return close();
      const target = path.trim().endsWith('.md') ? path.trim() : `${path.trim()}.md`;
      await api.createEntry(vaultId, target, 'file', md);
      close();
      toast(t('Als Notiz gespeichert'), 'success');
      navigate({ name: 'vault', vaultId, path: target });
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={message ? t('Antwort als Notiz speichern') : t('Als Notiz speichern')}
      onClose={close}
      footer={
        <>
          <button className="btn" type="button" onClick={close}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="ai-note-form" disabled={saving || !vaultId}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="ai-note-form" className="modal-body" onSubmit={submit}>
        {vaults && !vaults.length ? (
          <p>{t('Du hast keinen Vault mit Schreibrecht.')}</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor="ai-note-vault">{t('Vault')}</label>
              <select id="ai-note-vault" className="input" value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
                {vaults?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ai-note-path">{t('Pfad')}</label>
              <input id="ai-note-path" className="input" value={path} maxLength={400} onChange={(e) => setPath(e.target.value)} />
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}

/** Standard / on / off for a preset that may stay unset. */
type Tri = 'default' | 'on' | 'off';
const toTri = (v: boolean | null | undefined): Tri => (v === true ? 'on' : v === false ? 'off' : 'default');
const fromTri = (v: Tri): boolean | null => (v === 'on' ? true : v === 'off' ? false : null);
const triOptions = (): { value: Tri; label: string }[] => [
  { value: 'default', label: t('Standard') },
  { value: 'on', label: t('An') },
  { value: 'off', label: t('Aus') },
];

/** Several of a list switched on (W-7: switches instead of checkboxes): one row per entry. */
function ToggleList({ items, selected, onChange, mono }: { items: { id: string; name: string }[]; selected: string[]; onChange: (ids: string[]) => void; mono?: boolean }) {
  return (
    <ul className="ai-folder-skills ai-toggle-list">
      {items.map((k) => (
        <li key={k.id}>
          <span className={mono ? 'mono' : undefined}>{k.name}</span>
          <Toggle label={k.name} checked={selected.includes(k.id)} onChange={(on) => onChange(on ? [...selected, k.id] : selected.filter((x) => x !== k.id))} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Presets of a folder (like a ChatGPT project): the template of every chat started in it – model, thinking, level,
 * web search, system prompt and parameters. Existing chats keep what they have; each new chat can still deviate.
 */
function FolderSettingsDialog({ folderId }: { folderId: string }) {
  const folder = useAi((s) => s.folders.find((f) => f.id === folderId));
  const config = useAi((s) => s.config);
  const skills = useAi((s) => s.skills);
  const mcpServers = useAi((s) => s.config?.mcp?.servers ?? NO_SERVERS);
  const helpers = useAiHelpers((s) => s.helpers);
  useEffect(() => {
    void loadAiHelpers();
  }, []);
  if (!folder) return null;
  const p = folder.settings;
  const change = async (patch: AiFolderSettings): Promise<boolean> => (await updateFolderSettings(folder.id, patch)) !== null;
  const models = config?.models ?? [];
  const model = models.find((m) => m.id === p.modelId);
  const levels = model?.efforts?.length ? model.efforts : AI_EFFORTS.filter((e) => (e !== 'max' && e !== 'xhigh') || models.some((m) => m.efforts?.includes(e)));
  const params: AiParams = { ...EMPTY_AI_PARAMS, ...p.params };
  // The live switches (memory, 2.32) are no template: "Zurücksetzen" leaves them alone.
  const empty = !Object.keys(p).filter((k) => k !== 'memory' && k !== 'files' && k !== 'helpers').length;
  return (
    <Modal
      title={t('Ordner-Einstellungen: {name}', { name: folder.name })}
      onClose={close}
      size="lg"
      className="ai-settings-dialog"
      footer={
        <>
          <button className="btn" disabled={empty} onClick={() => void change({ modelId: null, think: null, effort: null, webSearch: null, systemPrompt: '', params: { ...EMPTY_AI_PARAMS }, skills: [], mcp: null })}>
            {t('Zurücksetzen')}
          </button>
          <span className="spacer" />
          <button className="btn primary" onClick={close}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <p className="setting-desc ai-dialog-intro">{t('Vorlage für neue Chats in „{name}“. Bestehende Chats bleiben unverändert, und jeder Chat kann einzeln abweichen. „Standard“ übernimmt deine Einstellungen.', { name: folder.name })}</p>
        <SelectSetting name={t('Modell')} value={p.modelId ?? ''} options={[['', t('Standard')], ...models.map((m): [string, string] => [m.id, m.name])]} onChange={(modelId) => change({ modelId: modelId || null })} />
        <SegmentedSetting name={t('Nachdenken')} desc={t('Gilt für Modelle, die nachdenken können.')} value={toTri(p.think)} options={triOptions()} onChange={(v) => change({ think: fromTri(v) })} />
        <SelectSetting name={t('Gründlichkeit')} value={p.effort ?? ''} options={[['', t('Standard')], ...levels.map((l): [string, string] => [l, t(EFFORT_NAMES[l])])]} onChange={(effort) => change({ effort: (effort || null) as AiEffort | null })} />
        {config?.webSearch && <SegmentedSetting name={t('Websuche')} value={toTri(p.webSearch)} options={triOptions()} onChange={(v) => change({ webSearch: fromTri(v) })} />}
        <PromptField name={t('System-Prompt')} value={p.systemPrompt ?? ''} placeholder={t('z. B. Du hilfst bei diesem Projekt und antwortest knapp.')} onChange={(systemPrompt) => change({ systemPrompt })} />
        {config?.skills?.enabled && skills.length > 0 && (
          <SettingItem name={t('Skills in diesem Ordner')} desc={t('Gelten in jedem Chat des Ordners, als hättest du sie mit /name aufgerufen.')} wide>
            <ToggleList mono items={skills} selected={p.skills ?? []} onChange={(ids) => change({ skills: ids })} />
          </SettingItem>
        )}
        {mcpServers.length > 0 && (
          <>
            <SegmentedSetting
              name={t('MCP-Server in diesem Ordner')}
              desc={t('Welche Server neue Fragen im Ordner nutzen. Im Eingabefeld bleibt es je Frage umschaltbar.')}
              value={p.mcp ? 'choose' : 'default'}
              options={[
                { value: 'default', label: t('Standard') },
                { value: 'choose', label: t('Auswahl') },
              ]}
              onChange={(v) => change({ mcp: v === 'choose' ? mcpServers.filter((m) => m.defaultOn).map((m) => m.id) : null })}
            />
            {p.mcp && <ToggleList items={mcpServers} selected={p.mcp} onChange={(ids) => change({ mcp: ids })} />}
          </>
        )}
        <SettingsHeading>{t('Parameter')}</SettingsHeading>
        <ParamsEditor value={params} onChange={(patch) => change({ params: patch })} />
        {/* 2.32 (C, D): unlike the template above, these apply at once to every chat in the folder. */}
        <SettingsHeading>{t('Für alle Chats im Ordner')}</SettingsHeading>
        <SegmentedSetting
          name={t('Dateien ablegen')}
          desc={
            p.files === 'folder'
              ? t('Neue Dateien der Chats hier landen in „Dateien“ im Ordner „{name}“ (wird beim ersten Mal angelegt). Bestehende Dateien bleiben, wo sie sind.', { name: folder.name })
              : t('Neue Dateien der Chats hier landen in „Alle Dateien“, wie bisher.')
          }
          value={p.files === 'folder' ? 'folder' : 'root'}
          options={[
            { value: 'root', label: t('In „Alle Dateien“') },
            { value: 'folder', label: t('Im eigenen Ordner') },
          ]}
          onChange={(v) => void change({ files: v === 'folder' ? 'folder' : null })}
        />
        {helpers.length > 0 && (
          <>
            <SegmentedSetting
              name={t('Helfer in diesem Ordner')}
              desc={p.helpers?.length ? t('Nur die gewählten Helfer bekommt das Chat-Modell hier angeboten. Gilt sofort für alle Chats im Ordner.') : t('Alle deine Helfer werden angeboten. Gilt sofort für alle Chats im Ordner.')}
              value={p.helpers?.length ? 'choose' : 'all'}
              options={[
                { value: 'all', label: t('Alle') },
                { value: 'choose', label: t('Auswahl') },
              ]}
              onChange={(v) => void change({ helpers: v === 'choose' ? [helpers[0].id] : null })}
            />
            {!!p.helpers?.length && <ToggleList items={helpers} selected={p.helpers} onChange={(ids) => void change({ helpers: ids.length ? ids : null })} />}
          </>
        )}
        {config?.memory && (
          <>
            <SettingItem
              name={t('Gedächtnis')}
              desc={
                p.memory === false
                  ? t('Aus: Chats in diesem Ordner lesen dein Gedächtnis nicht und lernen nichts daraus. Gilt sofort für alle Chats im Ordner; einzelne Chats können abweichen.')
                  : t('Chats in diesem Ordner nutzen dein Gedächtnis und lernen dazu. Gilt sofort für alle Chats im Ordner; einzelne Chats können abweichen.')
              }
            >
              <Toggle checked={p.memory !== false} label={t('Gedächtnis')} onChange={(on) => void change({ memory: on ? null : false })} />
            </SettingItem>
          </>
        )}
      </div>
    </Modal>
  );
}
