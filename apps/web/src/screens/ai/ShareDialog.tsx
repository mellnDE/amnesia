import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Eye, Info, MessageSquare, Pencil, Quote, Search, ShieldCheck, Users, X } from 'lucide-react';
import { t, type AiShareEntry, type AiSharesDTO, type AiShareTargets, type UserSummary } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { Avatar, Modal } from '../../components/ui';
import { reloadChats } from './store';
import { chatSharesInput, folderSharesInput, roleLabel, shareHint, shareSuggestions, withRole, withShare, type ShareCandidate } from './sharing';

/**
 * "Teilen …" of an own folder or chat (2.25, package B, preview 4): search for users and groups (no public link), the
 * list with the role (folder: "Ansehen"/"Bearbeiten", chat: read only), "Entfernen", the box that says what the roles
 * allow. Every change is saved at once with the whole list (`PUT …/shares`); "Fertig" only closes.
 */
export interface ShareTarget {
  kind: 'folder' | 'chat';
  id: string;
  name: string;
}

const useShareDialog = create<{ target: ShareTarget | null }>(() => ({ target: null }));
export const openShareDialog = (target: ShareTarget) => useShareDialog.setState({ target });
const closeShareDialog = () => useShareDialog.setState({ target: null });

/** Renders the dialog while one is asked for (into <body>: the column is sticky, Modal has no portal). */
export function ShareDialogHost() {
  const target = useShareDialog((s) => s.target);
  if (!target || typeof document === 'undefined') return null;
  return createPortal(<ShareDialog key={`${target.kind}:${target.id}`} target={target} onClose={closeShareDialog} />, document.body);
}

/** Picture of a user (avatar) or a group (people icon on the accent). */
export function ShareAvatar({ entry, size = 26 }: { entry: Pick<AiShareEntry, 'kind' | 'id' | 'name' | 'avatarVersion'>; size?: number }) {
  if (entry.kind === 'group')
    return (
      <span className="avatar grp-avatar" title={entry.name} style={{ width: size, height: size }}>
        <Users size={Math.round(size * 0.55)} aria-hidden />
      </span>
    );
  return <Avatar id={entry.id} name={entry.name} size={size} version={entry.avatarVersion ?? 0} />;
}

export function ShareDialog({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const folder = target.kind === 'folder';
  const [owner, setOwner] = useState<UserSummary | null>(null);
  const [list, setList] = useState<AiShareEntry[] | null>(null);
  const [targets, setTargets] = useState<AiShareTargets | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [saving, setSaving] = useState(false);
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const loaded = list !== null;
  // The search field is disabled until the list is there, so `autoFocus` missed it and the dialog put the focus on
  // "Fertig" (R3-F06): typing went nowhere. Once loaded it gets the focus – not on touch screens (keyboard), not when
  // the user already moved on to another field.
  useEffect(() => {
    if (!loaded) return;
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const el = document.activeElement;
    if (!touch && !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) searchRef.current?.focus({ preventScroll: true });
  }, [loaded]);

  useEffect(() => {
    const load = folder ? api.aiFolderShares(target.id) : api.aiChatShares(target.id);
    load.then(
      (r: AiSharesDTO) => {
        setOwner(r.owner);
        setList(r.shares);
      },
      (e) => {
        toastError(e);
        onClose();
      },
    );
    api.aiShareTargets().then(setTargets, () => setTargets({ users: [], groups: [] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.kind, target.id]);

  const suggestions = useMemo(() => shareSuggestions(targets, query, list ?? []), [targets, query, list]);
  const open = query.trim().length > 0;

  /** Saves the whole new list; shown at once, the server's answer wins (on an error the list goes back). */
  const save = async (next: AiShareEntry[]) => {
    if (!list) return;
    const before = list;
    setList(next);
    setSaving(true);
    try {
      const r = folder ? await api.setAiFolderShares(target.id, folderSharesInput(next)) : await api.setAiChatShares(target.id, chatSharesInput(next));
      setList(r.shares);
      setOwner(r.owner);
      // The column's stacks, counts and "Mit mir geteilt" of the others follow (live channel there).
      void reloadChats({ quiet: true });
    } catch (e) {
      setList(before);
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  const add = (c: ShareCandidate) => {
    if (!list) return;
    setQuery('');
    setActive(0);
    void save(withShare(list, c));
  };

  const title = folder ? t('„{name}“ teilen', { name: target.name }) : t('Chat teilen');
  return (
    <Modal
      title={title}
      onClose={onClose}
      className="share-modal"
      footer={
        <>
          {folder ? (
            <span className="hint share-foot-hint">{t('Änderungen gelten sofort.')}</span>
          ) : (
            !!list?.length && (
              <button type="button" className="btn danger" disabled={saving} onClick={() => void save([]).then(onClose)}>
                {t('Teilen beenden')}
              </button>
            )
          )}
          <div className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        {!folder && (
          <p className="share-chat-title">
            <MessageSquare size={14} aria-hidden /> {target.name}
          </p>
        )}
        <div className={`share-search ${open ? 'is-open' : ''}`}>
          <label className="share-input">
            <Search size={15} aria-hidden />
            <input
              ref={searchRef}
              autoFocus
              value={query}
              placeholder={t('Name, @Benutzer oder Gruppe …')}
              aria-label={t('Benutzer oder Gruppe suchen')}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={open && suggestions[active] ? `${listId}-${active}` : undefined}
              disabled={!list}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  // Closes the suggestions, not the dialog.
                  e.stopPropagation();
                  e.preventDefault();
                  setQuery('');
                } else if (e.key === 'ArrowDown' && suggestions.length) {
                  e.preventDefault();
                  setActive((i) => (i + 1) % suggestions.length);
                } else if (e.key === 'ArrowUp' && suggestions.length) {
                  e.preventDefault();
                  setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (suggestions[active]) add(suggestions[active]);
                }
              }}
            />
          </label>
          {open && (
            <div className="share-suggest" role="listbox" id={listId} aria-label={t('Vorschläge')}>
              {suggestions.length ? (
                suggestions.map((c, i) => (
                  <div
                    key={`${c.kind}:${c.id}`}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className={`share-row ${i === active ? 'is-hover' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(c)}
                  >
                    <ShareAvatar entry={c} />
                    <div className="share-who">
                      <div className="share-name">{c.name}</div>
                      <div className="hint">{c.kind === 'user' ? `@${c.username}` : shareHint(c)}</div>
                    </div>
                    <span className="faint share-add">{t('Hinzufügen')}</span>
                  </div>
                ))
              ) : (
                <div className="share-row share-none faint">{targets ? t('Niemand gefunden') : t('Lädt …')}</div>
              )}
            </div>
          )}
        </div>
        <div className="share-label">{folder ? t('Zugriff') : t('Kann ansehen')}</div>
        <div className="share-list" aria-busy={!list}>
          {list === null ? (
            <p className="faint">{t('Lädt …')}</p>
          ) : (
            <>
              {folder && owner && (
                <div className="share-row">
                  <Avatar id={owner.id} name={owner.displayName} size={26} version={owner.avatarVersion ?? 0} />
                  <div className="share-who">
                    <div className="share-name">{t('{name} (du)', { name: owner.displayName })}</div>
                    <div className="hint">@{owner.username}</div>
                  </div>
                  <span className="faint share-owner">{t('Besitzer')}</span>
                </div>
              )}
              {!folder && !list.length && <p className="faint share-empty">{t('Noch mit niemandem geteilt.')}</p>}
              {list.map((e) => (
                <div key={`${e.kind}:${e.id}`} className="share-row" data-share={e.name}>
                  <ShareAvatar entry={e} />
                  <div className="share-who">
                    <div className="share-name">{e.name}</div>
                    <div className="hint">{shareHint(e)}</div>
                  </div>
                  {folder ? (
                    <select
                      className="input small share-role"
                      aria-label={t('Rolle von {name}', { name: e.name })}
                      value={e.role}
                      disabled={saving}
                      onChange={(ev) => void save(withRole(list, e, ev.target.value as 'viewer' | 'editor' | 'remove'))}
                    >
                      <option value="viewer">{roleLabel('viewer')}</option>
                      <option value="editor">{roleLabel('editor')}</option>
                      <option disabled>──────</option>
                      <option value="remove">{t('Entfernen')}</option>
                    </select>
                  ) : (
                    <button type="button" className="icon-btn" aria-label={t('{name} entfernen', { name: e.name })} title={t('Entfernen')} disabled={saving} onClick={() => void save(withRole(list, e, 'remove'))}>
                      <X size={15} />
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
        <div className="share-explain">
          {folder ? (
            <>
              <div>
                <Eye size={14} aria-hidden />
                <span>
                  <b>{t('Ansehen:')}</b> {t('alle Chats im Ordner lesen und forken, eigene Chats darin anlegen. Wissen und Anweisungen des Ordners gelten auch für sie.')}
                </span>
              </div>
              <div>
                <Pencil size={14} aria-hidden />
                <span>
                  <b>{t('Bearbeiten:')}</b> {t('zusätzlich Wissen und Anweisungen des Ordners ändern.')}
                </span>
              </div>
              <div>
                <ShieldCheck size={14} aria-hidden />
                <span>{t('Jede Frage läuft mit den Rechten der fragenden Person: Notizen aus Vaults, die sie nicht lesen darf, bleiben draußen. Dein Gedächtnis bleibt privat.')}</span>
              </div>
              {/* R3-BV04 (a), R3-BV06: who reads what in a shared folder, and that its instructions steer every member's AI. */}
              <div>
                <Users size={14} aria-hidden />
                <span>
                  {t('Chats im Ordner lesen alle Mitglieder. Die Anweisungen des Ordners wirken in den Chats aller Mitglieder, mit deren Werkzeugen.')}{' '}
                  {/* S-181: reading tools ask first when the instructions are someone else's. */}
                  {t('Stammen Anweisungen oder Wissen von jemand anderem, fragt die KI einmal je Chat, bevor sie eigene Notizen, Dateien oder MCP-Server liest.')}
                </span>
              </div>
              <div>
                <Quote size={14} aria-hidden />
                <span>{t('Antworten können Inhalte aus Notizen zitieren – wer den Ordner sieht, sieht diese Zitate.')}</span>
              </div>
            </>
          ) : (
            <>
              <div>
                <Eye size={14} aria-hidden />
                <span>
                  <b>{t('Nur Ansicht:')}</b> {t('Sie finden den Chat unter „Mit mir geteilt“, lesen neue Antworten live mit und können ihn in einen eigenen Fork kopieren. Weiterschreiben kannst nur du.')}
                </span>
              </div>
              <div>
                <Info size={14} aria-hidden />
                <span>{t('Kein öffentlicher Link. Quellen aus Vaults, die jemand nicht lesen darf, sieht er nicht.')}</span>
              </div>
              <div>
                <Quote size={14} aria-hidden />
                <span>{t('Antworten können Inhalte aus deinen Notizen zitieren – wer den Chat sieht, sieht diese Zitate.')}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
