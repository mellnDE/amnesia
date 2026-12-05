import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Camera, ImagePlus, KeyRound, Star, Trash2, Users, X } from 'lucide-react';
import { CAPABILITIES, CAPABILITY_LABELS, can, type Capability, type EffectiveAccessDTO, type GroupDTO, type UserDTO, type VaultDTO, t } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError, useApp } from '../lib/store';
import { formatBytes } from '../lib/util';
import { Avatar, Modal, Skeleton, confirm, openMenu, prompt } from '../components/ui';
import { SettingItem, SettingsHeading, TextSetting, ToggleSetting } from '../components/settings-ui';
import { AiAccessRows, CapabilitySource, quotaText } from './access-summary';
import { LimitInput } from './AdminGroups';

/** Capabilities only full admins may grant (mirrors ADMIN_ONLY_CAPS on the server). */
export const ADMIN_ONLY_CAPS: Capability[] = ['user.manage', 'group.manage'];

/** Short labels for the permission preview in the user table. */
export const CAPABILITY_SHORT: Record<Capability, string> = {
  'vault.create': 'Erstellen',
  'vault.delete': 'Löschen',
  'vault.share': 'Teilen',
  'user.manage': 'Benutzer',
  'group.manage': 'Gruppen',
  'ai.use': 'Ask AI',
  'ai.mcp': 'MCP',
  'ai.connections': 'Eigene KI',
};

/** User managers may not edit administrators. */
export function canEditUser(me: UserDTO | null, u: UserDTO): boolean {
  return !!me && (me.isAdmin || !u.isAdmin);
}

/** Avatar with a camera button: upload directly, or change/remove via menu when a picture exists. */
export function AvatarEditor({ user, size = 32, onChange, disabled }: { user: UserDTO; size?: number; onChange: (u: UserDTO) => void; disabled?: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const remove = async () => {
    try {
      onChange(await api.removeUserAvatar(user.id));
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <span className="avatar-edit" style={{ width: size, height: size }} onClick={(e) => e.stopPropagation()}>
      <Avatar id={user.id} name={user.displayName} version={user.avatarVersion} size={size} />
      {!disabled && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              if (f.size > 2 * 1024 * 1024) return toast(t('Bild ist zu groß (max. 2 MB)'), 'error');
              try {
                onChange(await api.setUserAvatar(user.id, f));
                toast(t('Profilbild aktualisiert'), 'success');
              } catch (err) {
                toastError(err);
              }
            }}
          />
          <button
            type="button"
            className="avatar-edit-btn"
            aria-label={t('Profilbild von {displayName} ändern', { displayName: user.displayName })}
            title={t('Profilbild ändern')}
            onClick={(e) => {
              if (!user.avatarVersion) return fileRef.current?.click();
              openMenu(e, [
                { label: t('Bild ändern …'), icon: <ImagePlus size={15} />, onClick: () => fileRef.current?.click() },
                { label: t('Bild entfernen'), icon: <Trash2 size={15} />, danger: true, onClick: () => void remove() },
              ]);
            }}
          >
            <Camera size={Math.max(11, Math.round(size * 0.3))} />
          </button>
        </>
      )}
    </span>
  );
}

/** Popup with all settings of one user (opened by clicking a row in Administration → Benutzer). */
/**
 * The user as the dialog shows it right after a change, before the server answers (switches react at once). Since 2.25
 * the switches show the personal rights (`personalCapabilities`): a change of `capabilities` is one of them (R3-T07).
 */
export function optimisticUser(u: UserDTO, patch: Parameters<typeof api.updateUser>[1]): UserDTO {
  const { password: _pw, ...visible } = patch;
  return { ...u, ...visible, ...(visible.capabilities ? { personalCapabilities: visible.capabilities } : {}) } as UserDTO;
}

export function AdminUserDialog({ user: initial, onClose, onChange, onDeleted }: { user: UserDTO; onClose: () => void; onChange: (u: UserDTO) => void; onDeleted: () => void }) {
  const me = useApp((s) => s.user);
  const [u, setUState] = useState(initial);
  // The newest state, also between renders: two quick switches must build on each other, not on the same render.
  const latest = useRef(initial);
  const setU = (next: UserDTO) => {
    latest.current = next;
    setUState(next);
  };
  const self = u.id === me?.id;
  const editable = canEditUser(me, u);

  const changed = (next: UserDTO) => {
    setU(next);
    onChange(next);
  };
  // Requests in flight and the newest server answer (W-17): late replies of older requests must not overwrite a
  // newer switch. While requests run, the optimistic state stays; when the last one settles, the newest answer wins
  // (or, if all failed, the last confirmed state comes back).
  const pending = useRef(0);
  const seq = useRef(0);
  const confirmed = useRef<{ seq: number; user: UserDTO }>({ seq: 0, user: initial });
  /** Saves instantly (2.18.1, U-1); `false` when the server refused. */
  async function update(patch: Parameters<typeof api.updateUser>[1]): Promise<boolean> {
    const mine = ++seq.current;
    pending.current++;
    // Optimistic for switches (they react immediately); settled by the server below.
    setU(optimisticUser(latest.current, patch));
    let ok = false;
    try {
      const res = await api.updateUser(initial.id, patch);
      if (mine > confirmed.current.seq) confirmed.current = { seq: mine, user: res };
      ok = true;
    } catch (e) {
      toastError(e);
    }
    if (--pending.current === 0) changed(confirmed.current.user);
    return ok;
  }
  /** A new avatar (its own request): only the picture changes, pending switches stay as they are. */
  const avatarChanged = (next: UserDTO) => {
    confirmed.current = { ...confirmed.current, user: { ...confirmed.current.user, avatarVersion: next.avatarVersion } };
    changed({ ...latest.current, avatarVersion: next.avatarVersion });
  };
  // The switches are the user's own rights (2.25); what applies through groups shows below each one.
  const own = (x: UserDTO) => x.personalCapabilities ?? x.capabilities;
  const toggleCap = async (cap: Capability, on: boolean) => {
    const caps = own(latest.current);
    await update({ capabilities: on ? [...new Set([...caps, cap])] : caps.filter((c) => c !== cap) });
    loadAccess();
  };

  /** Groups and where the rights come from (2.25). */
  const [access, setAccess] = useState<EffectiveAccessDTO | null>(null);
  // Failed: no endless placeholders (Gegenprüfung B, BV-03); the switches stay usable without their origin.
  const [accessFailed, setAccessFailed] = useState(false);
  const accessLoading = !access && !accessFailed;
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [allGroups, setAllGroups] = useState<GroupDTO[]>([]);
  const manageGroups = can(me, 'group.manage');
  const loadAccess = () =>
    api
      .userAccess(initial.id)
      .then((r) => {
        setAccess(r.access);
        setGroupIds(r.groupIds);
        setAccessFailed(false);
      })
      .catch(() => setAccessFailed(true));
  useEffect(() => {
    loadAccess();
    if (manageGroups) api.adminGroups().then(setAllGroups).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id]);
  const setGroup = async (gid: string, member: boolean) => {
    try {
      if (member) await api.addGroupMember(gid, initial.id);
      else await api.removeGroupMember(gid, initial.id);
      // The rights through the group changed: the user row of the list too.
      const fresh = (await api.adminUsers()).find((x) => x.id === initial.id);
      if (fresh) changed(fresh);
    } catch (e) {
      toastError(e);
    }
    loadAccess();
  };

  return (
    <Modal
      title={t('Benutzer bearbeiten')}
      size="lg"
      className="admin-user-dialog"
      onClose={onClose}
      footer={
        <>
          <button
            className="btn"
            disabled={!editable}
            onClick={async () => {
              const pw = await prompt({ title: t('Neues Passwort für {username}', { username: u.username }), label: t('Passwort (min. 8 Zeichen)'), okLabel: t('Setzen') });
              if (!pw) return;
              if (await update({ password: pw })) toast(t('Passwort gesetzt. Bestehende Sitzungen wurden beendet.'), 'success');
            }}
          >
            <KeyRound size={15} /> {t('Passwort zurücksetzen')}
          </button>
          <button
            className="btn danger solid admin-user-delete"
            disabled={self || !editable}
            onClick={async () => {
              if (!(await confirm({ title: t('Benutzer löschen?'), message: t('{displayName} (@{username}) wird endgültig gelöscht.', { displayName: u.displayName, username: u.username }), okLabel: t('Löschen'), danger: true }))) return;
              try {
                await api.deleteUser(u.id);
                onDeleted();
              } catch (e) {
                toastError(e);
              }
            }}
          >
            <Trash2 size={15} /> <span>{t('Löschen')}</span>
          </button>
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <div className="row user-dialog-head">
          <AvatarEditor user={u} size={64} onChange={avatarChanged} disabled={!editable} />
          <div className="flex-fill">
            <div className="user-dialog-name">{u.displayName}</div>
            <div className="hint">@{u.username}</div>
            {!editable && <div className="hint">{t('Administratoren können nur von Administratoren bearbeitet werden.')}</div>}
          </div>
        </div>

        <TextSetting name={t('Anzeigename')} value={u.displayName} maxLength={64} disabled={!editable} validate={(v) => !!v.trim()} onChange={(displayName) => update({ displayName: displayName.trim() })} />

        <SettingsHeading>{t('Rolle & Status')}</SettingsHeading>
        <ToggleSetting name={t('Administrator (alle Rechte)')} checked={u.isAdmin} disabled={!me?.isAdmin || self} onChange={(isAdmin) => void update({ isAdmin }).then(loadAccess)} />
        <ToggleSetting name={t('Konto aktiv')} desc={t('Gesperrte Konten können sich nicht anmelden.')} checked={!u.disabled} disabled={self || !editable} onChange={(on) => void update({ disabled: !on })} />

        <SettingsHeading>{t('Gruppen')}</SettingsHeading>
        <p className="setting-desc">{t('Rechte, KI-Kontingent und Freigaben aller Gruppen gelten zusammen; das Großzügigste zählt.')}</p>
        <div className="chip-list ud-groups">
          {(access?.groups ?? []).map((g) => (
            <span key={g.id} className="chip ud-chip" data-group={g.name}>
              {g.isDefault ? <Star size={12} aria-label={t('Standardgruppe')} /> : <Users size={12} />}
              <span className="chip-label">{g.name}</span>
              {manageGroups && (
                <button type="button" className="chip-x" aria-label={t('Aus „{name}“ entfernen', { name: g.name })} onClick={() => void setGroup(g.id, false)}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
          {/* 2.25.1 (B): the groups arrive a moment later; chips hold their row meanwhile. */}
          {accessLoading && <Skeleton variant="chips" count={2} />}
          {access && !access.groups.length && <span className="faint">{t('In keiner Gruppe.')}</span>}
          {manageGroups && allGroups.some((g) => !groupIds.includes(g.id)) && (
            <select
              className="input small ud-add"
              aria-label={t('Zu Gruppe hinzufügen')}
              value=""
              onChange={(e) => {
                if (e.target.value) void setGroup(e.target.value, true);
              }}
            >
              <option value="">{t('+ Gruppe …')}</option>
              {allGroups
                .filter((g) => !groupIds.includes(g.id))
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </select>
          )}
        </div>

        <SettingsHeading>{t('Rechte')}</SettingsHeading>
        <p className="setting-desc">{t('Der Schalter vergibt ein Recht persönlich. Darunter steht, woher es wirkt.')}</p>
        {CAPABILITIES.map((c) => {
          const adminOnly = ADMIN_ONLY_CAPS.includes(c) || c === 'ai.connections';
          return (
            <ToggleSetting
              key={c}
              name={t(CAPABILITY_LABELS[c])}
              desc={
                access ? (
                  <CapabilitySource access={access} cap={c} adminOnly={adminOnly} />
                ) : !me?.isAdmin && adminOnly ? (
                  t('Nur durch Administratoren vergebbar.')
                ) : accessLoading ? (
                  // Where the right comes from follows with the access: a line holds its place.
                  <Skeleton label={false} width={150} height={10} />
                ) : undefined
              }
              checked={u.isAdmin || own(u).includes(c)}
              disabled={u.isAdmin || !editable || (!me?.isAdmin && adminOnly)}
              onChange={(on) => void toggleCap(c, on)}
            />
          );
        })}

        {accessLoading && (
          <>
            <SettingsHeading>{t('KI')}</SettingsHeading>
            <Skeleton variant="settings" count={1} />
            <Skeleton variant="rows" count={3} height={23} label={false} className="ud-ai-skel" />
          </>
        )}
        {access && (
          <>
            <SettingsHeading>{t('KI')}</SettingsHeading>
            <SettingItem
              name={t('Persönliches Datei-Kontingent')}
              desc={t('Leer: der größte Wert seiner Gruppen, jetzt {value}. Ein Wert hier geht vor, auch wenn er kleiner ist. Belegt: {used}.', {
                value: quotaText(access.quota.groupMb, access.quota.source === 'personal' ? [] : access.quota.groups),
                used: formatBytes(access.quota.usedBytes),
              })}
            >
              <LimitInput
                label={t('Persönliches Datei-Kontingent in MB')}
                unit="MB"
                value={access.quota.personalMb}
                placeholder={access.quota.groupMb ? String(access.quota.groupMb) : ''}
                disabled={!editable}
                onChange={(mb) =>
                  api
                    .setUserQuota(initial.id, mb)
                    .then(setAccess)
                    .catch(toastError)
                }
              />
            </SettingItem>
            <AiAccessRows access={access} />
          </>
        )}
        {me?.isAdmin && !self && <VaultTransfer user={u} />}
      </div>
    </Modal>
  );
}

/**
 * Admins move every vault of an account to another active one (A1-04), e.g. before deleting it – also when the owner
 * is gone. The admin gains no access by it unless choosing themselves.
 */
function VaultTransfer({ user }: { user: UserDTO }) {
  const [owned, setOwned] = useState<VaultDTO[] | null>(null);
  const [people, setPeople] = useState<UserDTO[]>([]);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    Promise.all([api.allVaults(), api.adminUsers()])
      .then(([vaults, users]) => {
        setOwned(vaults.filter((v) => v.owner.id === user.id));
        setPeople(users.filter((p) => p.id !== user.id && !p.disabled));
      })
      .catch(toastError);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);
  if (!owned) return null;
  return (
    <>
      <SettingsHeading>{t('Vaults')}</SettingsHeading>
      {owned.length === 0 ? (
        <p className="hint">{t('Besitzt keine Vaults.')}</p>
      ) : (
        <SettingItem
          name={t('Besitzt {count} Vault(s)', { count: owned.length })}
          desc={`${owned.map((v) => v.name).join(', ')} · ${t('Vor dem Löschen an ein anderes Konto übertragen. Der bisherige Besitzer bleibt Bearbeiter.')}`}
          wide
        >
          {/* R3-U: wraps at 320 px instead of pushing "Übertragen" past the dialog's edge. */}
          <div className="row wrap">
            <select className="input row-field" value={to} onChange={(e) => setTo(e.target.value)} aria-label={t('Vaults übertragen an')}>
              <option value="">{t('Übertragen an …')}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName} (@{p.username})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={!to || busy}
              onClick={async () => {
                const target = people.find((p) => p.id === to);
                if (!target) return;
                if (!(await confirm({ title: t('Vaults übertragen?'), message: t('{count} Vault(s) von @{from} gehen an @{to}.', { count: owned.length, from: user.username, to: target.username }), okLabel: t('Übertragen') }))) return;
                setBusy(true);
                try {
                  const n = await api.transferUserVaults(user.id, to);
                  toast(t('{count} Vault(s) übertragen', { count: n }), 'success');
                  setTo('');
                  await load();
                } catch (e) {
                  toastError(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <ArrowRightLeft size={15} /> {t('Übertragen')}
            </button>
          </div>
        </SettingItem>
      )}
    </>
  );
}
