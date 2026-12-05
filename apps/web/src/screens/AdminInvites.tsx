import { useEffect, useRef, useState } from 'react';
import { Copy, Link2, Minus, Plus, Save, Trash2, X } from 'lucide-react';
import { VAULT_ROLE_LABELS, can, type InviteDTO, type MemberRole, type UserDTO, type VaultDTO, locale, t } from '@vault/shared';
import { api } from '../lib/connection';
import { routeHref } from '../lib/router';
import { toast, toastError, useApp } from '../lib/store';
import { relativeTime } from '../lib/util';
import { Avatar, confirm, EmptyState, LoadFailed, Modal, Skeleton } from '../components/ui';
import { SettingItem, ToggleSetting } from '../components/settings-ui';
import { AdminUserDialog } from './AdminUserDialog';

const STATUS_LABELS: Record<InviteDTO['status'], string> = { get active() {
    return t('Aktiv');
  }, get disabled() {
    return t('Deaktiviert');
  }, get expired() {
    return t('Abgelaufen');
  }, get 'used-up'() {
    return t('Aufgebraucht');
  } };

export function inviteLink(token: string): string {
  return `${location.origin}${location.pathname}${routeHref({ name: 'invite', token })}`;
}

async function copyLink(token: string) {
  try {
    await navigator.clipboard.writeText(inviteLink(token));
    toast(t('Einladungslink kopiert'), 'success');
  } catch {
    toast(inviteLink(token), 'info');
  }
}

const formatDate = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

/** Admin tab: enable registration through invite links and manage the links. */
export function InvitesTab() {
  const { user: me, info, setInfo } = useApp();
  const [invites, setInvites] = useState<InviteDTO[] | null>(null);
  const [enabled, setEnabled] = useState<boolean>(info?.invitesEnabled ?? false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<InviteDTO | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () =>
    api
      .invites()
      .then((list) => {
        setInvites(list);
        setFailed(false);
      })
      .catch((e) => {
        toastError(e);
        setFailed(true);
      });
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (value: boolean) => {
    setEnabled(value);
    try {
      const s = await api.updateSettings({ invitesEnabled: value });
      setEnabled(s.invitesEnabled);
      if (info) setInfo({ ...info, invitesEnabled: s.invitesEnabled });
      toast(s.invitesEnabled ? t('Einladungen aktiviert') : t('Einladungen deaktiviert'), 'success');
    } catch (err) {
      setEnabled(!value);
      toastError(err);
    }
  };

  return (
    <div>
      <div className="admin-settings">
        <ToggleSetting
          name={t('Einladungen aktivieren')}
          desc={
            <>
              {t('Mit einem Einladungslink kann sich jemand selbst ein Konto anlegen (mit den Standardrechten für neue Benutzer). Ist die Funktion aus, funktionieren keine Links.')}
              {!can(me, 'admin.settings') && t(' Nur Administratoren können das ändern.')}
            </>
          }
          checked={enabled}
          disabled={!can(me, 'admin.settings')}
          onChange={(v) => void toggle(v)}
        />
      </div>
      <div className="row admin-intro">
        <h3 className="admin-list-title">{t('Einladungslinks')}</h3>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Plus size={16} /> {t('Einladung erstellen')}
        </button>
      </div>
      {!invites && (failed ? <LoadFailed onRetry={() => void load()} /> : <Skeleton variant="rows" count={2} height={49} />)}
      {invites && !invites.length && <EmptyState icon={<Link2 size={22} />} title={t('Noch keine Einladungen.')} hint={t('Mit „Einladung erstellen“ bekommst du einen Link, mit dem sich jemand selbst ein Konto anlegt.')} />}
      {invites && invites.length > 0 && (
        <div className="table-scroll">
          <table className="table invites-table">
            <thead>
              <tr>
                <th>{t('Einladung')}</th>
                <th>{t('Gültig bis')}</th>
                <th>{t('Nutzungen')}</th>
                <th>{t('Vaults')}</th>
                <th>{t('Status')}</th>
                <th aria-label={t('Aktionen')} />
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr
                  key={i.id}
                  data-invite={i.id}
                  className="clickable-row"
                  role="button"
                  tabIndex={0}
                  title={t('Einladung bearbeiten')}
                  onClick={() => setEditing(i)}
                  onKeyDown={(e) => {
                    // Like a button (W-24): Enter and Space open the row.
                    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                      e.preventDefault();
                      setEditing(i);
                    }
                  }}
                >
                  <td>
                    <div>{i.label || <span className="faint">{t('Ohne Bezeichnung')}</span>}</div>
                    <div className="faint small-text">
                      {i.createdBy ? t('erstellt {created} von {name}', { created: relativeTime(i.createdAt), name: i.createdBy.displayName }) : t('erstellt {created}', { created: relativeTime(i.createdAt) })}
                    </div>
                  </td>
                  <td>{i.expiresAt ? formatDate(i.expiresAt) : <span className="faint">{t('Unbegrenzt')}</span>}</td>
                  <td title={i.usedBy.map((u) => `${u.user.displayName} (@${u.user.username}), ${formatDate(u.usedAt)}`).join('\n') || undefined}>
                    {i.uses} / {i.maxUses ?? '∞'}
                    {i.usedBy.length > 0 && <div className="faint small-text">{i.usedBy.map((u) => u.user.username).join(', ')}</div>}
                  </td>
                  <td>
                    {i.vaults.length ? (
                      i.vaults.map((v) => (
                        <div key={v.vaultId} className="small-text">
                          {v.name ?? <span className="faint">{t('(gelöscht)')}</span>} <span className="faint">· {VAULT_ROLE_LABELS[v.role]}</span>
                        </div>
                      ))
                    ) : (
                      <span className="faint">–</span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${i.status === 'active' ? 'accent' : ''}`}>{STATUS_LABELS[i.status]}</span>
                  </td>
                  <td>
                    <div className="row tight end" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      <button className="icon-btn" title={t('Link kopieren')} aria-label={t('Link kopieren')} onClick={() => void copyLink(i.token)}>
                        <Copy size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        title={t('Einladung löschen')}
                        aria-label={t('Einladung löschen')}
                        onClick={async () => {
                          if (await deleteInvite(i)) void load();
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <InviteDialog
          onClose={() => setCreating(false)}
          onSaved={(invite) => {
            setCreating(false);
            void load();
            void copyLink(invite.token);
          }}
        />
      )}
      {editing && (
        <InviteDialog
          invite={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

async function deleteInvite(i: InviteDTO): Promise<boolean> {
  if (!(await confirm({ title: t('Einladung löschen?'), message: t('Der Link funktioniert danach nicht mehr. Bereits angelegte Konten bleiben bestehen.'), okLabel: t('Löschen'), danger: true }))) return false;
  try {
    await api.deleteInvite(i.id);
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

const VALIDITY = [
  ['keep', 'Unverändert'],
  ['1', '1 Tag ab jetzt'],
  ['7', '7 Tage ab jetzt'],
  ['30', '30 Tage ab jetzt'],
  ['never', 'Unbegrenzt'],
  ['date', 'Bis Datum …'],
] as const;

const localDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Creates an invite, or (with `invite`) changes validity, limit, vaults and status of an existing one. */
function InviteDialog({ invite, onClose, onSaved }: { invite?: InviteDTO; onClose: () => void; onSaved: (invite: InviteDTO) => void }) {
  const { user: me } = useApp();
  const editing = !!invite;
  const [label, setLabel] = useState(invite?.label ?? '');
  const [validity, setValidity] = useState<(typeof VALIDITY)[number][0]>(editing ? 'keep' : '7');
  const [date, setDate] = useState(invite?.expiresAt ? localDate(invite.expiresAt) : '');
  const [limited, setLimited] = useState(invite ? invite.maxUses !== null : true);
  // The field keeps what is typed (it may be empty for a moment); it is clamped to 1–10000 on blur (W-5).
  const [maxText, setMaxText] = useState(String(invite?.maxUses ?? Math.max(1, invite?.uses ?? 0)));
  const typed = Math.round(Number(maxText));
  const maxUses = Number.isFinite(typed) && maxText.trim() ? Math.min(10000, Math.max(1, typed)) : 1;
  const setMaxUses = (n: number) => setMaxText(String(n));
  const [vaults, setVaults] = useState<{ vaultId: string; role: MemberRole }[]>(invite?.vaults.map(({ vaultId, role }) => ({ vaultId, role })) ?? []);
  const [active, setActive] = useState(!invite?.disabled);
  const [allVaults, setAllVaults] = useState<VaultDTO[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // Only own vaults: an invite may not open a vault the admin cannot share (admins do not read foreign vaults).
    if (me?.isAdmin) api.vaults().then((vs) => setAllVaults(vs.filter((v) => v.role === 'owner'))).catch(toastError);
  }, [me?.isAdmin]);

  const expiresAt = (): string | null => {
    if (validity === 'never') return null;
    if (validity === 'date') return date ? new Date(`${date}T23:59:59`).toISOString() : null;
    return new Date(Date.now() + Number(validity) * 86_400_000).toISOString();
  };
  const available = allVaults.filter((v) => !vaults.some((x) => x.vaultId === v.id));
  const uses = invite?.uses ?? 0;
  // Accounts registered through the link: a click opens the user administration popup.
  const [managedUser, setManagedUser] = useState<UserDTO | null>(null);
  const openUser = async (id: string) => {
    try {
      const u = (await api.adminUsers()).find((x) => x.id === id);
      if (u) setManagedUser(u);
      else toast(t('Benutzer nicht gefunden'), 'error');
    } catch (e) {
      toastError(e);
    }
  };
  const vaultName = (id: string) => allVaults.find((x) => x.id === id)?.name ?? invite?.vaults.find((x) => x.vaultId === id)?.name ?? id;

  // Unsaved input: Escape, ✕ and a click beside the dialog ask first (W-6).
  const snapshot = JSON.stringify({ label, validity, date, limited, maxUses, vaults, active });
  const initialSnapshot = useRef(snapshot);
  const dirty = !busy && snapshot !== initialSnapshot.current;

  const save = async () => {
    setBusy(true);
    try {
      if (!invite) return onSaved(await api.createInvite({ label, expiresAt: expiresAt(), maxUses: limited ? maxUses : null, vaults }));
      onSaved(
        await api.updateInvite(invite.id, {
          label,
          ...(validity !== 'keep' && { expiresAt: expiresAt() }),
          maxUses: limited ? maxUses : null,
          disabled: !active,
          ...(me?.isAdmin && { vaults }),
        }),
      );
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  };

  return (
    <>
      <Modal title={editing ? t('Einladung bearbeiten') : t('Einladung erstellen')} onClose={onClose} dirty={dirty} size="lg">
        <form
          className="invite-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="modal-body">
            {invite && (
              <ToggleSetting
                name={t('Einladung aktiv')}
                desc={
                  <>
                    {t('Status: {status}. Deaktivierte Links funktionieren nicht, bis du sie wieder aktivierst.', { status: STATUS_LABELS[active ? (invite.status === 'disabled' ? 'active' : invite.status) : 'disabled'] })}
                  </>
                }
                checked={active}
                onChange={setActive}
              />
            )}
            <SettingItem name={t('Bezeichnung')} htmlFor="il" wide>
              <input id="il" className="input" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} placeholder={t('z. B. Team Marketing')} autoFocus={!editing} />
            </SettingItem>
            <SettingItem name={t('Gültigkeit')} htmlFor="iv" wide>
              <select id="iv" className="input" value={validity} onChange={(e) => setValidity(e.target.value as typeof validity)}>
                {VALIDITY.filter(([v]) => editing || v !== 'keep').map(([v, l]) => (
                  <option key={v} value={v}>
                    {v === 'keep' ? `${t(l)} (${invite?.expiresAt ? t('bis {date}', { date: formatDate(invite.expiresAt) }) : t('unbegrenzt')})` : t(l)}
                  </option>
                ))}
              </select>
              {validity === 'date' && <input className="input" type="date" aria-label={t('Gültig bis')} min={editing ? undefined : new Date().toISOString().slice(0, 10)} value={date} onChange={(e) => setDate(e.target.value)} required />}
            </SettingItem>
            <ToggleSetting
              name={t('Anzahl der Nutzungen begrenzen')}
              desc={
                invite && (
                  <span className={limited && maxUses <= uses ? 'warn-text' : undefined}>
                    {t('Bereits {n}× genutzt.', { n: uses })}
                    {limited && maxUses <= uses && t(' Mit diesem Limit kann sich niemand mehr registrieren.')}
                  </span>
                )
              }
              checked={limited}
              onChange={setLimited}
            />
            {limited && (
              <div className="row invite-stepper">
                <button type="button" className="icon-btn" aria-label={t('Limit verringern')} disabled={maxUses <= 1} onClick={() => setMaxUses(Math.max(1, maxUses - 1))}>
                  <Minus size={15} />
                </button>
                <input
                  className="input number-input"
                  type="number"
                  inputMode="numeric"
                  aria-label={t('Maximale Nutzungen')}
                  min={1}
                  max={10000}
                  value={maxText}
                  onChange={(e) => setMaxText(e.target.value)}
                  onBlur={() => setMaxUses(maxUses)}
                />
                <button type="button" className="icon-btn" aria-label={t('Limit erhöhen')} disabled={maxUses >= 10000} onClick={() => setMaxUses(Math.min(10000, maxUses + 1))}>
                  <Plus size={15} />
                </button>
              </div>
            )}
            {me?.isAdmin && (
              <SettingItem
                name={t('Zugriff auf Vaults (optional)')}
                desc={editing ? t('Gilt für künftige Registrierungen; bereits angelegte Konten behalten ihre Zugänge.') : t('Neue Konten werden diesen Vaults mit der gewählten Rolle hinzugefügt.')}
                wide
              >
                {vaults.map((v) => (
                  <div key={v.vaultId} className="row invite-vault">
                    <span className="flex-fill">{vaultName(v.vaultId)}</span>
                    <select className="input auto-width" aria-label={t('Rolle')} value={v.role} onChange={(e) => setVaults(vaults.map((x) => (x.vaultId === v.vaultId ? { ...x, role: e.target.value as MemberRole } : x)))}>
                      <option value="editor">{VAULT_ROLE_LABELS.editor}</option>
                      <option value="viewer">{VAULT_ROLE_LABELS.viewer}</option>
                    </select>
                    <button type="button" className="icon-btn" aria-label={t('Vault entfernen')} onClick={() => setVaults(vaults.filter((x) => x.vaultId !== v.vaultId))}>
                      <X size={15} />
                    </button>
                  </div>
                ))}
                {available.length > 0 && (
                  <select
                    className="input"
                    aria-label={t('Vault hinzufügen')}
                    value=""
                    onChange={(e) => e.target.value && setVaults([...vaults, { vaultId: e.target.value, role: 'editor' }])}
                  >
                    <option value="">{t('Vault hinzufügen …')}</option>
                    {available.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.owner.displayName})
                      </option>
                    ))}
                  </select>
                )}
              </SettingItem>
            )}
            {invite && invite.usedBy.length > 0 && (
              <SettingItem name={t('Genutzt von')} wide>
                {invite.usedBy.map((u) => (
                  <button key={u.user.id} type="button" className="invite-user" title={t('Benutzer verwalten')} onClick={() => void openUser(u.user.id)}>
                    <Avatar id={u.user.id} name={u.user.displayName} version={u.user.avatarVersion} size={22} />
                    <span>{u.user.displayName}</span>
                    <span className="faint small-text">
                      @{u.user.username} · {formatDate(u.usedAt)}
                    </span>
                  </button>
                ))}
              </SettingItem>
            )}
          </div>
          <div className="modal-footer">
            {invite && (
              <>
                <button type="button" className="btn danger solid" onClick={async () => (await deleteInvite(invite)) && onSaved(invite)}>
                  <Trash2 size={15} /> {t('Löschen')}
                </button>
                <button type="button" className="btn" onClick={() => void copyLink(invite.token)}>
                  <Copy size={15} /> {t('Link kopieren')}
                </button>
                <div className="spacer" />
              </>
            )}
            <button type="button" className="btn" onClick={onClose}>
              {t('Abbrechen')}
            </button>
            <button className="btn primary" disabled={busy || (validity === 'date' && !date)}>
              {editing ? (
                <>
                  <Save size={16} /> {t('Speichern')}
                </>
              ) : (
                <>
                  <Link2 size={16} /> {t('Erstellen und Link kopieren')}
                </>
              )}
            </button>
          </div>
        </form>
      </Modal>
      {managedUser && (
        <AdminUserDialog
          user={managedUser}
          onClose={() => setManagedUser(null)}
          onChange={setManagedUser}
          onDeleted={() => {
            setManagedUser(null);
            if (invite) onSaved(invite);
          }}
        />
      )}
    </>
  );
}
