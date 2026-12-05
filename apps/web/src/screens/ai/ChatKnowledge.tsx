import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Database, FileText, Folder, FolderOpen, Library, Lock, X } from 'lucide-react';
import { t, tn, type AiFolderKnowledgeDTO, type AiFolderKnowledgeItem, type AiKnowledgeVaultPick } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { Modal } from '../../components/ui';
import { KnowledgeMeter, KnowledgeRow, NotePicker, VaultPicker } from './FolderKnowledge';
import { addDraftKnowledge, draftDto, isDraftKnowledge, removeDraftKnowledge, useKnowledgeDraft } from './chat-knowledge-draft';

/**
 * "Wissen für diesen Chat" (2.24): a whole vault, folders and notes as the fixed knowledge of a single chat – what a
 * chat folder has on its page ("Wissen"), for one chat. The server reads it with the user's rights at every question
 * (protected notes never) and shares the budget with the folder's knowledge. Shown as quiet chips over the input; a
 * click opens the dialog, "×" removes an entry.
 */

interface ChatKnowledgeState {
  /** The knowledge of the chats seen so far (by chat id). */
  byChat: Record<string, AiFolderKnowledgeDTO>;
  /** The chat whose dialog is open. */
  open: string | null;
}

export const useChatKnowledge = create<ChatKnowledgeState>(() => ({ byChat: {}, open: null }));

const put = (chatId: string, data: AiFolderKnowledgeDTO) => useChatKnowledge.setState((s) => ({ byChat: { ...s.byChat, [chatId]: data } }));

/** Loads a chat's knowledge (quietly: a chat without access simply shows none); a new chat's waits in the input. */
export function loadChatKnowledge(chatId: string) {
  if (isDraftKnowledge(chatId)) return;
  api.aiChatKnowledge(chatId).then(
    (d) => put(chatId, d),
    () => undefined,
  );
}

export function openChatKnowledge(chatId: string) {
  useChatKnowledge.setState({ open: chatId });
}

export async function removeChatKnowledge(chatId: string, itemId: string) {
  if (isDraftKnowledge(chatId)) return removeDraftKnowledge(chatId, itemId);
  try {
    put(chatId, await api.removeAiChatKnowledge(chatId, itemId));
  } catch (e) {
    toastError(e);
  }
}

/** The short line of a chip: what the entry is (or why it is not used). */
export function chipSub(i: AiFolderKnowledgeItem, vaultOff = false): string {
  if (vaultOff) return t('abgeschaltet');
  if (i.state === 'protected') return t('geschützt');
  if (i.state === 'missing') return t('nicht mehr vorhanden');
  if (i.kind === 'vault') return t('ganzer Vault');
  if (i.kind === 'folder') return tn(i.notes ?? 0, '1 Notiz', '{n} Notizen');
  return t('Notiz');
}

/** The knowledge shown for `chatId`: a chat's from the server, a new chat's (`draft:…`, R2-F07) from the input. */
function useKnowledgeData(chatId: string): AiFolderKnowledgeDTO | undefined {
  const saved = useChatKnowledge((s) => s.byChat[chatId]);
  const draft = useKnowledgeDraft((s) => (isDraftKnowledge(chatId) ? s.slots[chatId] : undefined));
  return isDraftKnowledge(chatId) ? draftDto(draft ?? []) : saved;
}

/** The chat's knowledge as a quiet row of chips above the input (variant A of the 2.24 preview). */
export function ChatKnowledgeChips({ chatId }: { chatId: string }) {
  const data = useKnowledgeData(chatId);
  useEffect(() => loadChatKnowledge(chatId), [chatId]);
  if (!data?.items.length) return null;
  return (
    <div className="ai-kn-chips" role="group" aria-label={t('Wissen für diesen Chat')}>
      {data.items.map((i) => {
        const off = !!data.vaultOff || i.state !== 'ok';
        return (
          <span key={i.id} className={`ai-kn-chip ${off ? 'is-off' : ''}`}>
            <button type="button" className="ai-kn-chip-main" title={i.path ? `${t('Wissen für diesen Chat …')}\n${i.vaultName}/${i.path}` : t('Wissen für diesen Chat …')} onClick={() => openChatKnowledge(chatId)}>
              {i.state === 'protected' ? <Lock size={13} /> : i.kind === 'vault' ? <Database size={13} /> : i.kind === 'folder' ? <Folder size={13} /> : <FileText size={13} />}
              <span className="ai-kn-chip-name">{i.title}</span>
              <span className="ai-kn-chip-sub">{chipSub(i, !!data.vaultOff)}</span>
            </button>
            <button type="button" className="ai-kn-chip-x" aria-label={t('„{name}“ aus dem Wissen entfernen', { name: i.title })} title={t('Entfernen')} onClick={() => void removeChatKnowledge(chatId, i.id)}>
              <X size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** The dialog "Wissen für diesen Chat": the list, "Ganzer Vault …", "Ordner oder Notiz …" and the budget bar. */
export function ChatKnowledgeDialog({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const data = useKnowledgeData(chatId) ?? null;
  const draft = isDraftKnowledge(chatId);
  const [picking, setPicking] = useState(false);
  const [pickingVault, setPickingVault] = useState(false);
  /** The vaults the picker of a new chat offered (their names and counts go into the pending entry). */
  const picks = useRef<AiKnowledgeVaultPick[]>([]);
  useEffect(() => loadChatKnowledge(chatId), [chatId]);
  const items = data?.items ?? [];
  const vaultOff = !!data?.vaultOff;
  const add = (input: Parameters<typeof api.addAiChatKnowledge>[1], done: () => void) =>
    api.addAiChatKnowledge(chatId, input).then((d) => {
      put(chatId, d);
      done();
    }, toastError);
  // A new chat (R2-F07): the vault waits in the input until the first message creates the chat.
  const pickVault = (vaultId: string) => {
    if (!draft) return void add({ kind: 'vault', vaultId }, () => setPickingVault(false));
    const v = picks.current.find((p) => p.vaultId === vaultId);
    if (addDraftKnowledge(chatId, { input: { kind: 'vault', vaultId }, item: { kind: 'vault', title: v?.name ?? vaultId, vaultId, vaultName: v?.name, size: 0, notes: v?.notes, state: 'ok' } })) setPickingVault(false);
  };
  const loadVaults = () =>
    draft
      ? api.aiDraftKnowledgeVaults().then((list) => {
          picks.current = list;
          const added = new Set(items.filter((i) => i.kind === 'vault').map((i) => i.vaultId));
          return list.map((v) => ({ ...v, added: added.has(v.vaultId) }));
        })
      : api.aiChatKnowledgeVaults(chatId);
  return (
    <>
      <Modal
        title={t('Wissen für diesen Chat')}
        className="ai-chat-kn"
        onClose={onClose}
        footer={
          <button type="button" className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        }
      >
        <div className="modal-body">
          <p className="ai-picker-hint">{t('Gilt für jede Frage in diesem Chat, bis du es entfernst. Die KI sucht bei jeder Frage die passenden Notizen heraus, geschützte Notizen bleiben draußen.')}</p>
          {draft && <p className="hint ai-chat-kn-draft">{t('Der Chat entsteht mit der ersten Nachricht – das Wissen geht schon bei ihr mit.')}</p>}
          {vaultOff ? (
            <p className="ai-kn-off" role="note">
              <Lock size={13} /> {t('Vom Admin abgeschaltet – Notizen gehen nicht an die KI')}
            </p>
          ) : (
            <div className="ai-chat-kn-add">
              <span className="faint">{t('Hinzufügen:')}</span>
              <button type="button" className="btn small" onClick={() => setPickingVault(true)}>
                <Database size={13} /> {t('Ganzer Vault …')}
              </button>
              <button type="button" className="btn small" onClick={() => setPicking(true)}>
                <FolderOpen size={13} /> {t('Ordner oder Notiz …')}
              </button>
            </div>
          )}
          {data && !items.length && <p className="faint ai-project-empty">{t('Noch kein Wissen. Ein ganzer Vault, Ordner oder Notizen gelten dann für jede Frage in diesem Chat.')}</p>}
          {items.length > 0 && (
            <div className="ai-chat-kn-list" role="list" aria-label={t('Wissen für diesen Chat')}>
              {items.map((i) => (
                <KnowledgeRow key={i.id} item={i} off={vaultOff} onRemove={() => void removeChatKnowledge(chatId, i.id)} />
              ))}
            </div>
          )}
          {/* A new chat: the sizes are known once it exists (no budget share yet). */}
          {!draft && <KnowledgeMeter data={data} />}
          {data?.folder && (
            <p className="ai-chat-kn-folder">
              <Library size={13} />
              <span>{tn(data.folder.entries, 'Dazu kommt das Wissen des Ordners „{name}“ (1 Eintrag). Ändern kannst du es auf der Ordner-Seite.', 'Dazu kommt das Wissen des Ordners „{name}“ ({n} Einträge). Ändern kannst du es auf der Ordner-Seite.', { name: data.folder.name })}</span>
            </p>
          )}
        </div>
      </Modal>
      {pickingVault && <VaultPicker load={loadVaults} addedTitle={t('Schon im Wissen dieses Chats')} onClose={() => setPickingVault(false)} onPick={pickVault} />}
      {picking && (
        <NotePicker
          added={items.filter((i) => i.kind === 'note' || i.kind === 'folder').map((i) => `${i.vaultId}|${i.kind}|${i.path}`)}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            if (!draft) return void add({ kind: p.kind, vaultId: p.vaultId, path: p.path }, () => setPicking(false));
            const item = { kind: p.kind, title: p.title, vaultId: p.vaultId, vaultName: p.vaultName, path: p.path, size: 0, notes: p.count, state: p.locked ? ('protected' as const) : ('ok' as const) };
            if (addDraftKnowledge(chatId, { input: { kind: p.kind, vaultId: p.vaultId, path: p.path }, item })) setPicking(false);
          }}
        />
      )}
    </>
  );
}

/** Mounted once per input: the dialog of the chat it belongs to, when opened (outside the input's form). */
export function ChatKnowledgeHost({ chatId }: { chatId: string | null }) {
  const open = useChatKnowledge((s) => s.open);
  if (!chatId || open !== chatId) return null;
  return <ChatKnowledgeDialog chatId={chatId} onClose={() => useChatKnowledge.setState({ open: null })} />;
}
