import { useHeldHeight } from '../lib/held-height';
import { useEffect, useRef, useState } from 'react';
import { Circle, EyeOff, ImagePlus, LogOut } from 'lucide-react';
import { CAPABILITIES, CAPABILITY_LABELS, can, type ArchiveLock, type EffectiveAccessDTO, type SessionDTO } from '@vault/shared';
import { AiAccessRows } from './access-summary';
import { api } from '../lib/connection';
import { toast, toastError, useApp } from '../lib/store';
import { signOut } from '../lib/sign-out';
import { relativeTime } from '../lib/util';
import { Avatar, Modal, Skeleton, useEdgeFade } from '../components/ui';
import { confirmDiscard, SegmentedSetting, SettingItem, TextSetting, ToggleSetting } from '../components/settings-ui';

import { t } from '@vault/shared';

export function AccountDialog({ onClose, onLogout }: { onClose: () => void; onLogout?: () => void }) {
  const { user, setUser } = useApp();
  const [tab, setTab] = useState<'profile' | 'security' | 'sessions' | 'archive'>('profile');
  const tabsRef = useEdgeFade<HTMLDivElement>();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [sessions, setSessions] = useState<SessionDTO[] | null>(null);
  const heldSessions = useHeldHeight('vault.held.sessions', !sessions);
  // Busy states (W-18): the password change and the session being signed out.
  const [changing, setChanging] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  // Typed but not saved (password fields, archive form): closing asks first (W-6).
  const [archiveDirty, setArchiveDirty] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  /** Rights with their origin (2.25). */
  const [access, setAccess] = useState<EffectiveAccessDTO | null>(null);
  // Failed: the placeholders go (no endless shimmer, Gegenprüfung B BV-03); the rights stay without their origin.
  const [accessFailed, setAccessFailed] = useState(false);
  const accessLoading = !access && !accessFailed;
  useEffect(() => {
    api
      .myAccess()
      .then(setAccess)
      .catch(() => setAccessFailed(true));
  }, []);

  // Read already while the dialog opens (2.25.1, Prüfbericht P6-b): by the time „Geräte“ is clicked the list is there,
  // the dialog does not grow under the pointer; on the tab it is read again (the list shown meanwhile stays).
  useEffect(() => {
    api
      .sessions()
      .then((list) => setSessions((s) => s ?? list))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (tab === 'sessions')
      api
        .sessions()
        .then(setSessions)
        .catch((e) => {
          toastError(e);
          setSessions((s) => s ?? []);
        });
  }, [tab]);

  if (!user) return null;
  /** Instant save of the profile (2.18.1, U-1); `false` when the server refused. */
  const saveMe = async (patch: Parameters<typeof api.updateMe>[0]): Promise<boolean> => {
    try {
      setUser(await api.updateMe(patch));
      return true;
    } catch (err) {
      toastError(err);
      return false;
    }
  };
  // Real input (password, archive protection) has its own primary button: "Fertig" is then a plain button.
  const formTab = tab === 'security' || tab === 'archive';
  const tabButton = (id: typeof tab, label: string) => (
    <button
      role="tab"
      aria-selected={tab === id}
      className={tab === id ? 'active' : ''}
      // Leaving "Archiv" unmounts its form: ask before its input is lost (the password fields live on above).
      onClick={async () => id !== tab && (tab !== 'archive' || (await confirmDiscard(archiveDirty))) && setTab(id)}
    >
      {label}
    </button>
  );

  async function logout() {
    // Shared with "Abmelden und registrieren": asks before unsynced offline changes are lost (Q-10).
    if (!(await signOut())) return;
    onClose();
    onLogout?.();
  }

  const dirty = !!(current || next) || archiveDirty;
  const revoke = async (id: string) => {
    setRevoking(id);
    try {
      await api.revokeSession(id);
    } catch (err) {
      toastError(err);
    }
    try {
      setSessions(await api.sessions());
    } catch (err) {
      toastError(err);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <Modal
      title={t('Konto')}
      size="lg"
      onClose={onClose}
      dirty={dirty}
      footer={
        <button className={formTab ? 'btn' : 'btn primary'} onClick={async () => (await confirmDiscard(dirty)) && onClose()}>
          {t('Fertig')}
        </button>
      }
    >
      <div className="modal-body">
        <div className="tabs" ref={tabsRef} role="tablist" aria-label={t('Konto')}>
          {tabButton('profile', t('Profil'))}
          {tabButton('security', t('Passwort'))}
          {tabButton('sessions', t('Geräte'))}
          {tabButton('archive', t('Archiv'))}
        </div>

        {tab === 'archive' && <ArchiveSettings onDirty={setArchiveDirty} />}

        {tab === 'profile' && (
          <>
            <div className="profile-head">
              <Avatar id={user.id} name={user.displayName} version={user.avatarVersion} size={64} />
              <div className="row wrap">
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
                      setUser(await api.uploadAvatar(f));
                      toast(t('Profilbild aktualisiert'), 'success');
                    } catch (err) {
                      toastError(err);
                    }
                  }}
                />
                <button className="btn small" onClick={() => fileRef.current?.click()}>
                  <ImagePlus size={14} /> {t('Profilbild hochladen')}
                </button>
                {user.avatarVersion > 0 && (
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      try {
                        setUser(await api.removeAvatar());
                      } catch (err) {
                        toastError(err);
                      }
                    }}
                  >
                    {t('Entfernen')}
                  </button>
                )}
              </div>
              <span className="hint">{t('PNG, JPEG oder WebP, max. 2 MB. Wird auf 256×256 Pixel zugeschnitten.')}</span>
            </div>
            <SettingItem name={t('Benutzername')}>
              <span className="muted">@{user.username}</span>
            </SettingItem>
            <TextSetting name={t('Anzeigename')} value={user.displayName} maxLength={64} validate={(v) => !!v.trim()} autoComplete="name" onChange={(displayName) => saveMe({ displayName: displayName.trim() })} />
            <SegmentedSetting
              name={t('Status')}
              desc={t('Unsichtbar: andere sehen dich nicht als online und sehen deinen Cursor nicht.')}
              value={user.presence}
              options={[
                { value: 'online', label: t('Online'), icon: <Circle size={13} /> },
                { value: 'invisible', label: t('Unsichtbar'), icon: <EyeOff size={13} /> },
              ]}
              onChange={(presence) => void saveMe({ presence })}
            />
            <ToggleSetting
              name={t('Andere dürfen mich zu Vaults einladen')}
              desc={t('Bereits geteilte Vaults bleiben erhalten, wenn du das ausschaltest.')}
              checked={user.allowInvites}
              onChange={(allowInvites) => void saveMe({ allowInvites })}
            />
            {/* 2.25: the rights that apply – own and through groups – with their origin, and the AI part (read only). */}
            {/* 2.25.1 (B): the groups and the AI part arrive a moment later; placeholders hold their room. */}
            <SettingItem name={t('Rechte')} desc={accessLoading ? <Skeleton label={false} width={160} height={10} /> : !access ? undefined : access.groups.length ? t('Gruppen: {names}', { names: access.groups.map((g) => g.name).join(', ') }) : t('In keiner Gruppe.')} wide>
              <div className="row wrap badge-row">
                {user.isAdmin && <span className="badge accent">{t('Administrator')}</span>}
                {CAPABILITIES.filter((c) => user.capabilities.includes(c)).map((c) => {
                  const from = access?.capabilities.find((x) => x.cap === c);
                  return (
                    <span key={c} className="badge" title={from && !from.personal && from.groups.length ? t('über {groups}', { groups: from.groups.map((g) => `„${g}“`).join(', ') }) : undefined}>
                      {t(CAPABILITY_LABELS[c])}
                    </span>
                  );
                })}
                {!user.isAdmin && !user.capabilities.length && <span className="faint">{t('Keine')}</span>}
              </div>
            </SettingItem>
            {access && can(user, 'ai.use') && <AiAccessRows access={access} />}
            {/* Tools, models and the line "Modelle im Einzelnen" (2.25.1, C). */}
            {accessLoading && can(user, 'ai.use') && <Skeleton variant="rows" count={3} height={23} className="ud-ai-skel" />}
            <div className="form-actions">
              {/* Signing out yourself destroys nothing: a plain button (W-12); red stays for other devices. */}
              <button className="btn" onClick={logout}>
                <LogOut size={15} /> {t('Abmelden')}
              </button>
            </div>
          </>
        )}

        {tab === 'security' && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (changing || !current || next.length < 8) return;
              setChanging(true);
              try {
                await api.changePassword(current, next);
                setCurrent('');
                setNext('');
                toast(t('Passwort geändert. Andere Geräte wurden abgemeldet.'), 'success');
              } catch (err) {
                toastError(err);
              } finally {
                setChanging(false);
              }
            }}
          >
            <SettingItem name={t('Aktuelles Passwort')} htmlFor="cp" wide>
              <input id="cp" className="input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
            </SettingItem>
            <SettingItem name={t('Neues Passwort')} desc={t('Mindestens 8 Zeichen. Alle anderen Sitzungen werden beendet.')} htmlFor="np" wide>
              <input id="np" className="input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
            </SettingItem>
            <div className="form-actions">
              <button className="btn primary" aria-busy={changing || undefined} disabled={changing || !current || next.length < 8}>
                {t('Passwort ändern')}
              </button>
            </div>
          </form>
        )}

        {tab === 'sessions' && (
          // The list's height of the last time while it loads (2.25.1, Prüfbericht P6-b: with many sessions „Fertig“ jumped 304 px).
          <div aria-busy={!sessions || undefined} ref={heldSessions.ref} style={heldSessions.style}>
            {!sessions && <Skeleton variant="rows" count={3} height={57} className="account-sessions-skel" />}
            {(sessions ?? []).map((s) => (
              <div key={s.id} className="list-item">
                <div className="flex-fill">
                  <div>
                    {s.device || t('Unbekanntes Gerät')} {s.current && <span className="badge accent">{t('Dieses Gerät')}</span>}
                  </div>
                  <div className="hint">
                    {t('Angemeldet {created} · zuletzt aktiv {seen}', { created: relativeTime(s.createdAt), seen: relativeTime(s.lastSeenAt) })}
                  </div>
                </div>
                {!s.current && (
                  <button className="btn small danger solid" aria-busy={revoking === s.id || undefined} disabled={revoking !== null} onClick={() => void revoke(s.id)}>
                    {t('Abmelden')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

const LOCK_LABELS: Record<ArchiveLock, { title: string; hint: string }> = {
  none: { get title() {
    return t('Kein Schutz');
  }, get hint() {
    return t('Das Archiv ist nur ausgeblendet und mit einem Klick erreichbar.');
  } },
  password: { get title() {
    return t('Kontopasswort');
  }, get hint() {
    return t('Zum Öffnen des Archivs wird dein Passwort abgefragt (doppelte Absicherung).');
  } },
  pin: { get title() {
    return t('PIN');
  }, get hint() {
    return t('Zum Öffnen des Archivs wird eine eigene PIN (6–8 Ziffern) abgefragt.');
  } },
};

/** Account → Archiv: how archived vaults are protected. */
function ArchiveSettings({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const { user, setUser } = useApp();
  const [mode, setMode] = useState<ArchiveLock>(user?.archiveLock ?? 'none');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const dirty = !!user && (mode !== user.archiveLock || !!pin || !!pin2 || !!password);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  if (!user) return null;
  const changed = mode !== user.archiveLock || mode === 'pin';
  const pinOk = mode !== 'pin' || (/^\d{6,8}$/.test(pin) && pin === pin2);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pinOk || !password) return;
        setBusy(true);
        try {
          const r = await api.setArchiveLock(mode, password, mode === 'pin' ? pin : undefined);
          setUser(r.user);
          setPassword('');
          setPin('');
          setPin2('');
          toast(mode === 'none' ? t('Archivschutz entfernt') : t('Archivschutz gespeichert'), 'success');
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="hint flush-top">
        {t('Archivierte Vaults sind auf der Startseite ausgeblendet und über das Archiv-Symbol oben erreichbar. Mit einem Schutz sind sie auch per Link und in der Suche gesperrt, bis du das Archiv entsperrst (15 Minuten pro Gerät).')}
      </p>
      <div className="archive-lock-options" role="radiogroup" aria-label={t('Archivschutz')}>
        {(Object.keys(LOCK_LABELS) as ArchiveLock[]).map((m) => (
          <label key={m} className={`archive-lock-option ${mode === m ? 'active' : ''}`}>
            <input type="radio" name="archive-lock" value={m} checked={mode === m} onChange={() => setMode(m)} />
            <span>
              <strong>{LOCK_LABELS[m].title}</strong>
              {user.archiveLock === m && <span className="badge accent">{t('aktiv')}</span>}
              <span className="hint">
                {LOCK_LABELS[m].hint}
              </span>
            </span>
          </label>
        ))}
      </div>
      {mode === 'pin' && (
        <div className="row wrap archive-lock-gap">
          <div className="field row-field">
            <label htmlFor="apin">{user.archiveLock === 'pin' ? t('Neue PIN') : t('PIN')}</label>
            <input id="apin" className="input" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} />
          </div>
          <div className="field row-field">
            <label htmlFor="apin2">{t('PIN wiederholen')}</label>
            <input id="apin2" className="input" type="password" inputMode="numeric" autoComplete="off" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, '').slice(0, 8))} />
          </div>
        </div>
      )}
      {changed && (
        <>
          <div className="field archive-lock-gap">
            <label htmlFor="apw">{t('Aktuelles Passwort (zur Bestätigung)')}</label>
            <input id="apw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {mode === 'pin' && pin && pin2 && pin !== pin2 && <p className="error-text">{t('Die PINs stimmen nicht überein.')}</p>}
          <button className="btn primary" disabled={busy || !password || !pinOk}>
            {t('Speichern')}
          </button>
        </>
      )}
    </form>
  );
}
