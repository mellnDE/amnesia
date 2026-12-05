import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Database, FileText, FileType, Folder, Library, Lock, Pencil, Plus, Search, X } from 'lucide-react';
import { t, tn, type AiFolderDTO, type AiFolderRole, type AiFolderKnowledgeDTO, type AiFolderKnowledgeItem, type AiKnowledgeVaultPick, type AiNotePick } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError, useApp } from '../../lib/store';
import { Avatar, Modal, openMenu } from '../../components/ui';
import { relativeTime } from '../../lib/util';
import { instructionsAuthor } from './sharing';
import { Toggle } from '../../components/settings-ui';
import { putFolder, useAi } from './store';

/**
 * A chat folder as a project (2.19, K3, like ChatGPT projects): "Wissen" – notes and folders of the vaults (read anew
 * at every question, never copied) and uploaded files every chat in the folder gets – and "Anweisungen", the folder's
 * system prompt, shown and edited on the folder page instead of only in the settings dialog. Protected notes cannot be
 * added and fall out (with a hint) when they are protected later. A whole vault (2.23) is searched at every question.
 */
/** Characters of a text file as a size (the knowledge counts characters). */
const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/**
 * `role` (2.25, package B): the owner and "Bearbeiten" change knowledge and instructions; "Ansehen" only reads them
 * (in a folder shared with the user).
 */
export function FolderProject({ folder, role = 'owner' }: { folder: AiFolderDTO; role?: AiFolderRole }) {
  const canEdit = role !== 'viewer';
  const [data, setData] = useState<AiFolderKnowledgeDTO | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickingVault, setPickingVault] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const filesOn = useAi((s) => s.config?.files.enabled ?? false);
  const load = useCallback(() => {
    api.aiFolderKnowledge(folder.id).then(setData, () => setData({ items: [], chars: 0, budget: 1 }));
  }, [folder.id]);
  useEffect(load, [load]);

  const addFiles = async (files: File[]) => {
    for (const f of files) {
      try {
        const file = await api.uploadAiFile(f.name, f);
        setData(await api.addAiFolderKnowledge(folder.id, { kind: 'file', fileId: file.id }));
      } catch (e) {
        toastError(e);
      }
    }
  };
  const remove = (item: AiFolderKnowledgeItem) => api.removeAiFolderKnowledge(folder.id, item.id).then(setData, toastError);
  const items = data?.items ?? [];
  // The admin switched the vault tools off (2.23): notes, folders and whole vaults stay listed but go nowhere.
  const vaultOff = !!data?.vaultOff;
  const offItem = (i: AiFolderKnowledgeItem) => vaultOff && i.kind !== 'file';
  return (
    <div className="ai-project" aria-label={t('Projekt')}>
      <section className="ai-project-card">
        <h2 className="ai-project-head">
          <Library size={14} /> {t('Wissen')}
          {items.length > 0 && <span className="faint ai-project-count">· {tn(items.length, '1 Eintrag', '{n} Einträge')}</span>}
          <span className="spacer" />
          {canEdit && (!vaultOff || filesOn) && (
            <button
              type="button"
              className="btn small"
              aria-haspopup="menu"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                openMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
                  !vaultOff && { label: t('Notiz oder Ordner …'), icon: <FileText size={14} />, onClick: () => setPicking(true) },
                  !vaultOff && { label: t('Ganzer Vault …'), icon: <Database size={14} />, onClick: () => setPickingVault(true) },
                  filesOn && { label: t('Datei hochladen …'), icon: <FileType size={14} />, onClick: () => fileInput.current?.click() },
                ]);
              }}
            >
              <Plus size={13} /> {t('Hinzufügen')}
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept=".txt,.md,.markdown,.csv,.json,.pdf,.xml,.html,.yaml,.yml,.toml"
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
        </h2>
        {vaultOff && (
          <p className="ai-kn-off" role="note">
            <Lock size={13} /> {t('Vom Admin abgeschaltet – Notizen gehen nicht an die KI')}
          </p>
        )}
        {/* Until the list is there its usual height is kept (the empty state's line, invisible; BV-06d): the cards
            stand one below the other on a phone and everything below moved 34 px. */}
        {!data && (
          <p className="faint ai-project-empty is-pending" aria-hidden="true">
            {t('Notizen, Ordner und Dateien, die jeder Chat in diesem Ordner kennt.')}
          </p>
        )}
        {data && !items.length && <p className="faint ai-project-empty">{t('Notizen, Ordner und Dateien, die jeder Chat in diesem Ordner kennt.')}</p>}
        {items.map((i) => (
          <KnowledgeRow key={i.id} item={i} off={offItem(i)} onRemove={canEdit ? () => void remove(i) : undefined} />
        ))}
        <KnowledgeMeter data={data} />
      </section>
      <Instructions folder={folder} role={role} />
      {pickingVault && (
        <VaultPicker
          load={() => api.aiKnowledgeVaults(folder.id)}
          onClose={() => setPickingVault(false)}
          onPick={(vaultId) =>
            api.addAiFolderKnowledge(folder.id, { kind: 'vault', vaultId }).then((d) => {
              setData(d);
              setPickingVault(false);
            }, toastError)
          }
        />
      )}
      {picking && (
        <NotePicker
          added={items.filter((i) => i.kind === 'note' || i.kind === 'folder').map((i) => `${i.vaultId}|${i.kind}|${i.path}`)}
          onClose={() => setPicking(false)}
          onPick={(p) =>
            api.addAiFolderKnowledge(folder.id, { kind: p.kind, vaultId: p.vaultId, path: p.path }).then((d) => {
              setData(d);
              setPicking(false);
            }, toastError)
          }
        />
      )}
    </div>
  );
}

/** The folder's system prompt and its "Vault-Wissen" preset, editable in place. */
function Instructions({ folder, role }: { folder: AiFolderDTO; role: AiFolderRole }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(folder.settings.systemPrompt ?? '');
  const models = useAi((s) => s.config?.models);
  const vaultTools = useAi((s) => !!s.config?.tools.vault);
  const save = async (settings: AiFolderDTO['settings']) => {
    try {
      const f = await api.updateAiFolder(folder.id, { settings });
      // Own folder or one shared with the role "Bearbeiten" (2.25).
      putFolder(f);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
  const model = folder.settings.modelId ? models?.find((m) => m.id === folder.settings.modelId)?.name : null;
  // S-181: who wrote the instructions (shared folders only).
  const me = useApp((s) => s.user?.id);
  const author = instructionsAuthor(folder, role, me, relativeTime);
  return (
    <section className="ai-project-card">
      <h2 className="ai-project-head">
        <Pencil size={14} /> {t('Anweisungen')}
        <span className="spacer" />
        {!editing && role !== 'viewer' && (
          <button
            type="button"
            className="icon-btn small"
            title={t('Anweisungen bearbeiten')}
            aria-label={t('Anweisungen bearbeiten')}
            onClick={() => {
              setDraft(folder.settings.systemPrompt ?? '');
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
        )}
      </h2>
      {!editing && author && (
        <div className={`ai-instr-author faint ${author.foreign ? 'is-foreign' : ''}`}>
          {folder.instructionsBy && <Avatar id={folder.instructionsBy.id} name={folder.instructionsBy.displayName} size={16} version={folder.instructionsBy.avatarVersion ?? 0} />}
          <span>{author.text}</span>
        </div>
      )}
      {editing ? (
        <form
          className="ai-instr-edit"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ systemPrompt: draft }).then((ok) => ok && setEditing(false));
          }}
        >
          <textarea
            className="input"
            rows={5}
            value={draft}
            maxLength={20_000}
            autoFocus
            aria-label={t('Anweisungen')}
            placeholder={t('Wie soll die KI in diesem Ordner antworten?')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <div className="ai-instr-actions">
            <button type="button" className="btn ghost small" onClick={() => setEditing(false)}>
              {t('Abbrechen')}
            </button>
            <button type="submit" className="btn primary small">
              {t('Speichern')}
            </button>
          </div>
        </form>
      ) : folder.settings.systemPrompt ? (
        <div className="ai-instr">{folder.settings.systemPrompt}</div>
      ) : (
        <p className="faint ai-project-empty">{t('Noch keine Anweisungen. Sie gelten für alle Chats in diesem Ordner, bei jeder Frage.')}</p>
      )}
      {/* The folder's other settings stay the owner's (2.25: "Bearbeiten" changes only knowledge and instructions). */}
      {vaultTools && role === 'owner' && (
        <div className="ai-instr-toggle">
          <span>
            <Library size={13} /> {t('Vault-Wissen in diesem Ordner: vor jeder Antwort suchen')}
          </span>
          <Toggle label={t('Vault-Wissen in diesem Ordner: vor jeder Antwort suchen')} checked={!!folder.settings.vaultKnowledge} onChange={(on) => void save({ vaultKnowledge: on })} />
        </div>
      )}
      {model && <div className="faint ai-kn-meter-label">{t('Modell: {name}', { name: model })}</div>}
    </section>
  );
}

/** One entry of a folder's or chat's knowledge (2.24: shared by the folder page and "Wissen für diesen Chat"). */
export function KnowledgeRow({ item: i, off, onRemove }: { item: AiFolderKnowledgeItem; off: boolean; /** Missing: read only (2.25, role "Ansehen"). */ onRemove?: () => void }) {
  const removeBtn = onRemove && (
    <button type="button" className="icon-btn small ai-kn-remove" aria-label={t('„{name}“ aus dem Wissen entfernen', { name: i.title })} onClick={onRemove}>
      <X size={13} />
    </button>
  );
  if (i.kind === 'vault')
    return (
      <div className={`ai-kn-item is-vault ${i.state !== 'ok' || off ? 'is-off' : ''}`} title={t('Ganzer Vault „{name}“', { name: i.title })}>
        <Database size={14} />
        <span className="ai-kn-stack">
          <span className="ai-kn-name">{i.title}</span>
          <span className="ai-kn-sub">{off ? t('abgeschaltet · wird nicht genutzt') : i.state === 'ok' ? t('ganzer Vault · wird je Frage durchsucht') : t('nicht mehr vorhanden')}</span>
        </span>
        {removeBtn}
      </div>
    );
  return (
    <div className={`ai-kn-item ${i.state !== 'ok' || off ? 'is-off' : ''}`} title={i.path ? `${i.vaultName}/${i.path}` : i.title}>
      {i.state === 'protected' ? <Lock size={14} /> : i.kind === 'folder' ? <Folder size={14} /> : i.kind === 'file' ? <FileType size={14} /> : <FileText size={14} />}
      <span className="ai-kn-name">{i.title}</span>
      <span className="ai-kn-sub">
        {off
          ? t('abgeschaltet · wird nicht genutzt')
          : i.state === 'protected'
            ? t('geschützt · wird nicht genutzt')
            : i.state === 'missing'
              ? t('nicht mehr vorhanden')
              : i.kind === 'folder'
                ? t('Ordner · {notes}', { notes: tn(i.notes ?? 0, '1 Notiz', '{n} Notizen') })
                : i.kind === 'file'
                  ? t('Datei · {size}', { size: formatSize(i.size) })
                  : t('Notiz · aktuell')}
      </span>
      {removeBtn}
    </div>
  );
}

/** The bar "belegt etwa … % des Wissens je Frage" under a knowledge list (whole vaults named, not counted). */
export function KnowledgeMeter({ data }: { data: AiFolderKnowledgeDTO | null }) {
  const items = data?.items ?? [];
  const vaultOff = !!data?.vaultOff;
  const offItem = (i: AiFolderKnowledgeItem) => vaultOff && i.kind !== 'file';
  const share = data ? Math.min(100, Math.round((data.chars / Math.max(1, data.budget)) * 100)) : 0;
  // A few short notes round to 0 % – say "<1" instead of claiming they take nothing (2.23).
  const shareText = share === 0 && (data?.chars ?? 0) > 0 ? '<1' : String(share);
  // Whole vaults take no fixed share: the label says that their fitting notes come along per question.
  const fixed = items.filter((i) => i.kind !== 'vault' && !offItem(i));
  const vaultNames = items
    .filter((i) => i.kind === 'vault' && i.state === 'ok' && !vaultOff)
    .map((i) => `„${i.title}“`)
    .join(', ');
  if (!fixed.length) return vaultNames ? <div className="faint ai-kn-meter-label">{t('Bei jeder Frage gehen die passenden Notizen aus {names} mit.', { names: vaultNames })}</div> : null;
  return (
    <>
      <div className="ai-kn-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} aria-label={t('Anteil am Wissens-Budget je Frage')}>
        <span style={{ width: `${share}%` }} />
      </div>
      <div className="faint ai-kn-meter-label">
        {data && data.chars > data.budget
          ? vaultNames
            ? t('Mehr als in eine Frage passt – genutzt werden die Abschnitte, die zur Frage passen, dazu passende Notizen aus {names}.', { names: vaultNames })
            : t('Mehr als in eine Frage passt – genutzt werden die Abschnitte, die zur Frage passen.')
          : vaultNames
            ? t('belegt etwa {n} % des Wissens je Frage, dazu passende Notizen aus {names}', { n: shareText, names: vaultNames })
            : t('belegt etwa {n} % des Wissens je Frage', { n: shareText })}
      </div>
    </>
  );
}

/** Picks a note or folder of the user's vaults (the knowledge's "Hinzufügen"); protected ones are shown, not taken. */
export function NotePicker({ added, onClose, onPick, only, title }: { added: string[]; onClose: () => void; onPick: (p: AiNotePick) => void; /** Only notes or only folders (2.24: the scope of a scheduled task). */ only?: AiNotePick['kind']; title?: string }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<AiNotePick[] | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => api.aiNotePicks(q).then((list) => setItems(only ? list.filter((i) => i.kind === only) : list), () => setItems([])), 150);
    return () => clearTimeout(timer);
  }, [q, only]);
  return (
    <Modal title={title ?? t('Notiz oder Ordner hinzufügen')} onClose={onClose}>
      <div className="modal-body">
        <label className="ai-picker-search">
          <Search size={15} />
          <input className="input" autoFocus value={q} placeholder={t('Name einer Notiz oder eines Ordners')} aria-label={t('Suchen')} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="ai-picker-list" role="listbox" aria-label={t('Notizen und Ordner')}>
          {items === null ? (
            <p className="faint">{t('Sucht …')}</p>
          ) : !items.length ? (
            <p className="faint">{q ? t('Keine Notiz passt zu „{q}“', { q }) : t('Keine Notizen gefunden.')}</p>
          ) : (
            items.map((i) => (
              <button
                key={`${i.vaultId}|${i.kind}|${i.path}`}
                type="button"
                role="option"
                aria-selected={false}
                className={`ai-kn-item ai-picker-item ${i.locked ? 'is-off' : ''} ${added.includes(`${i.vaultId}|${i.kind}|${i.path}`) ? 'is-added' : ''}`}
                disabled={i.locked || added.includes(`${i.vaultId}|${i.kind}|${i.path}`)}
                title={i.locked ? t('Geschützt – geht nie an die KI') : `${i.vaultName}/${i.path}`}
                onClick={() => onPick(i)}
              >
                {i.locked ? <Lock size={14} /> : i.kind === 'folder' ? <Folder size={14} /> : <FileText size={14} />}
                <span className="ai-kn-name">{i.title}</span>
                <span className="ai-kn-sub">{i.locked ? t('geschützt') : added.includes(`${i.vaultId}|${i.kind}|${i.path}`) ? t('bereits hinzugefügt') : [i.vaultName, i.kind === 'folder' && i.count !== undefined ? tn(i.count, '1 Notiz', '{n} Notizen') : ''].filter(Boolean).join(' · ')}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Picks a whole vault for the knowledge (2.23): the readable ones with their notes; one already added is greyed out. */
export function VaultPicker({ load, onClose, onPick, addedTitle = t('Schon im Wissen dieses Ordners') }: { load: () => Promise<AiKnowledgeVaultPick[]>; onClose: () => void; onPick: (vaultId: string) => void; addedTitle?: string }) {
  const [items, setItems] = useState<AiKnowledgeVaultPick[] | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current().then(setItems, () => setItems([]));
  }, []);
  return (
    <Modal title={t('Vault hinzufügen')} onClose={onClose}>
      <div className="modal-body">
        <p className="ai-picker-hint">{t('Die KI durchsucht den ganzen Vault bei jeder Frage und nimmt die Notizen, die passen. Geschützte Notizen bleiben draußen.')}</p>
        <div className="ai-picker-list" role="listbox" aria-label={t('Vaults')}>
          {items === null ? (
            <p className="faint">{t('Lädt …')}</p>
          ) : !items.length ? (
            <p className="faint">{t('Kein Vault zum Durchsuchen')}</p>
          ) : (
            items.map((v) => (
              <button
                key={v.vaultId}
                type="button"
                role="option"
                aria-selected={false}
                className={`ai-kn-item ai-picker-item ${v.added ? 'is-added' : ''}`}
                disabled={v.added}
                title={v.added ? addedTitle : v.name}
                onClick={() => onPick(v.vaultId)}
              >
                <Database size={14} />
                <span className="ai-kn-name">{v.name}</span>
                <span className="ai-kn-sub">
                  {v.added ? (
                    <>
                      <Check size={12} /> {t('bereits hinzugefügt')}
                    </>
                  ) : (
                    [v.readOnly ? t('nur lesen') : v.shared ? t('geteilt') : '', tn(v.notes, '1 Notiz', '{n} Notizen')].filter(Boolean).join(' · ')
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
