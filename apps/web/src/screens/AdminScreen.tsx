import { Fragment, useEffect, useRef, useState } from 'react';
import { AppTopbar } from '../components/AppTopbar';
import { navigateHome } from '../lib/navigation';
import { ArrowLeft, Copy, Database, ImagePlus, KeyRound, MoreHorizontal, Pencil, Puzzle, Trash2, Upload, UserPlus, Users } from 'lucide-react';
import { CAPABILITIES, CAPABILITY_LABELS, can, type GalaxyShape, GALAXY_SHAPES, type GroupDTO, type ServerSettings, type UserDTO, type VaultDTO, t, tn } from '@vault/shared';
import { themeOptions } from '../lib/themes';
import { api } from '../lib/connection';
import { navigate, useRoute } from '../lib/router';
import { toast, toastError, useApp } from '../lib/store';
import { relativeTime } from '../lib/util';
import { confirm, EmptyState, LoadFailed, Logo, Modal, openMenu, prompt, SkeletonTableRows, useEdgeFade } from '../components/ui';
import { NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, SettingsPageSkeleton, TextSetting, ToggleSetting } from '../components/settings-ui';
import { AccentPicker } from '../components/AccentPicker';
import { GalaxyBackground } from '../components/GalaxyBackground';
import { fillNodes } from '../components/fill-nodes';
import { galaxyShapeLabel } from '../lib/galaxy-prefs';
import { AdminUserDialog, AvatarEditor, CAPABILITY_SHORT, canEditUser } from './AdminUserDialog';
import { GroupsTab } from './AdminGroups';
import { InvitesTab } from './AdminInvites';
import { ADMIN_SLOTS } from '../modules/slots';
import { ModulesTab } from './AdminModules';
import { OcrSettings } from './AdminOcr';
import { AuditTab, type AuditSub } from './AdminAudit';

type CoreTab = 'users' | 'invites' | 'groups' | 'server' | 'modules' | 'vaults' | 'audit';
/** A core tab or a module's tab from the register's admin slots (2.36 A3), `m:<module id>`. */
type Tab = CoreTab | `m:${string}`;

const slotOf = (id: Tab) => (id.startsWith('m:') ? ADMIN_SLOTS.find((sl) => `m:${sl.moduleId}` === id) : undefined);

export function AdminScreen({ onLogout = () => undefined }: { onLogout?: () => void }) {
  const { user } = useApp();
  const core: [CoreTab, () => string, boolean][] = [
    ['users', () => t('Benutzer'), can(user, 'user.manage')],
    ['invites', () => t('Einladungen'), can(user, 'user.manage')],
    ['groups', () => t('Gruppen'), can(user, 'group.manage')],
    ['server', () => t('Server'), can(user, 'admin.settings')],
    // 2.36 D: installed modules (#/admin/module[/<id>]); after the Ask AI slot, which follows Server.
    ['modules', () => t('Module'), can(user, 'admin.settings')],
    ['vaults', () => t('Alle Vaults'), can(user, 'admin.settings')],
    ['audit', () => t('Protokoll'), can(user, 'admin.settings')],
  ];
  // Module tabs right after the core tab they name (Ask AI after Server).
  const tabs: [Tab, () => string, boolean][] = core.flatMap((c) => [c, ...ADMIN_SLOTS.filter((sl) => sl.after === c[0]).map((sl): [Tab, () => string, boolean] => [`m:${sl.moduleId}`, sl.label, sl.allowed(user)])]);
  const allowed = tabs.filter((t) => t[2]);
  const isAllowed = (id: Tab) => allowed.some((a) => a[0] === id);
  const route = useRoute();
  // Tabs with their own address: a module's (#/admin/ki/<page>, beta.4) and the audit log (#/admin/protokoll[/aufgaben], 2.25 E7).
  const routeTab = (): Tab | null => {
    if (route.name !== 'admin' || !route.tab) return null;
    if (route.tab === 'protokoll') return 'audit';
    if (route.tab === 'module') return 'modules';
    const sl = ADMIN_SLOTS.find((x) => x.tab === route.tab);
    return sl ? `m:${sl.moduleId}` : null;
  };
  const wanted = routeTab();
  const [tab, setTabState] = useState<Tab>(wanted && isAllowed(wanted) ? wanted : (allowed[0]?.[0] ?? 'users'));
  const setTab = (id: Tab) => {
    setTabState(id);
    const sl = slotOf(id);
    navigate(sl ? { name: 'admin', tab: sl.tab } : id === 'audit' ? { name: 'admin', tab: 'protokoll' } : id === 'modules' ? { name: 'admin', tab: 'module' } : { name: 'admin' }, true);
  };
  const auditSub: AuditSub = route.name === 'admin' && route.tab === 'protokoll' && route.page === 'aufgaben' ? 'tasks' : 'events';
  const page = route.name === 'admin' ? route.page : undefined;
  // A link to a tab with its own address while another tab is open switches to it.
  // An address naming no known tab (#/admin/foo) is put right (Sonnet A-06).
  const unknownTab = route.name === 'admin' && !!route.tab && !wanted;
  useEffect(() => {
    if (unknownTab) navigate({ name: 'admin' }, true);
  }, [unknownTab]);
  useEffect(() => {
    if (wanted && isAllowed(wanted)) setTabState(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, page]);
  const tabsRef = useEdgeFade<HTMLDivElement>();
  /** A group to show when the tab "Gruppen" opens (link from Server › Standardgruppe, 2.25). */
  const [focusGroup, setFocusGroup] = useState<string | null>(null);

  if (!allowed.length) {
    return (
      <div className="center-screen with-galaxy">
        <GalaxyBackground />
        <div className="card">
          <h1>{t('Keine Berechtigung')}</h1>
          <button className="btn" onClick={() => void navigateHome()}>
            {t('Zurück')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <AppTopbar onLogout={onLogout} contextTitle={t('Administration')} />
      <main className="page-body">
        <div className="tabs" ref={tabsRef} role="tablist" aria-label={t('Administration')}>
          {allowed.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label()}
            </button>
          ))}
        </div>
        {tab === 'users' && <UsersTab />}
        {tab === 'invites' && <InvitesTab />}
        {tab === 'groups' && <GroupsTab focus={focusGroup} />}
        {tab === 'server' && (
          <ServerTab
            onOpenGroup={(id) => {
              setFocusGroup(id);
              setTab('groups');
            }}
          />
        )}
        {ADMIN_SLOTS.map((sl) => tab === `m:${sl.moduleId}` && <Fragment key={sl.moduleId}>{sl.render({ page, onPage: (p) => navigate({ name: 'admin', tab: sl.tab, ...(p ? { page: p } : {}) }, true) })}</Fragment>)}
        {tab === 'modules' && <ModulesTab selected={page ?? null} onSelect={(id) => navigate({ name: 'admin', tab: 'module', ...(id ? { page: id } : {}) }, true)} />}
        {tab === 'vaults' && <VaultsTab />}
        {tab === 'audit' && <AuditTab sub={auditSub} onSub={(sub) => navigate(sub === 'tasks' ? { name: 'admin', tab: 'protokoll', page: 'aufgaben' } : { name: 'admin', tab: 'protokoll' }, true)} />}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function UsersTab() {
  const { user: me } = useApp();
  const [users, setUsers] = useState<UserDTO[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const load = () =>
    api
      .adminUsers()
      .then(setUsers)
      .catch(toastError)
      .finally(() => setLoaded(true));
  useEffect(() => {
    void load();
  }, []);

  const replace = (u: UserDTO) => setUsers((list) => list.map((x) => (x.id === u.id ? u : x)));
  const editingUser = users.find((u) => u.id === editing) ?? null;

  const rowMenu = (e: React.MouseEvent, u: UserDTO) =>
    openMenu(e, [
      { label: t('Bearbeiten …'), icon: <Pencil size={15} />, onClick: () => setEditing(u.id) },
      {
        label: t('Passwort zurücksetzen …'),
        icon: <KeyRound size={15} />,
        disabled: !canEditUser(me, u),
        onClick: async () => {
          const pw = await prompt({ title: t('Neues Passwort für {username}', { username: u.username }), label: t('Passwort (min. 8 Zeichen)'), okLabel: t('Setzen') });
          if (!pw) return;
          try {
            replace(await api.updateUser(u.id, { password: pw }));
            toast(t('Passwort gesetzt. Bestehende Sitzungen wurden beendet.'), 'success');
          } catch (err) {
            toastError(err);
          }
        },
      },
      'separator',
      {
        label: t('Löschen'),
        icon: <Trash2 size={15} />,
        danger: true,
        disabled: u.id === me?.id || !canEditUser(me, u),
        onClick: async () => {
          if (!(await confirm({ title: t('Benutzer löschen?'), message: t('{displayName} (@{username}) wird endgültig gelöscht.', { displayName: u.displayName, username: u.username }), okLabel: t('Löschen'), danger: true }))) return;
          await api.deleteUser(u.id).catch(toastError);
          void load();
        },
      },
    ]);

  return (
    <div>
      <div className="row admin-intro">
        <p className="muted flex-fill">
          {t('Klicke auf einen Benutzer, um seine Rechte, sein Profilbild und sein Konto zu bearbeiten. Administratoren haben alle Rechte.')}
        </p>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <UserPlus size={16} /> {t('Benutzer anlegen')}
        </button>
      </div>
      <div className="table-scroll">
        <table className="table users-table">
          <thead>
            <tr>
              <th>{t('Benutzer')}</th>
              <th>{t('Rechte')}</th>
              <th>{t('Status')}</th>
              <th />
            </tr>
          </thead>
          <tbody aria-busy={!loaded || undefined}>
            {!loaded && <SkeletonTableRows cols={4} rows={3} height={53} />}
            {users.map((u) => (
              <tr
                key={u.id}
                className="clickable-row"
                tabIndex={0}
                onClick={() => setEditing(u.id)}
                onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setEditing(u.id)}
                onContextMenu={(e) => rowMenu(e, u)}
                aria-label={t('{name} bearbeiten', { name: u.displayName })}
              >
                <td>
                  <div className="row">
                    <AvatarEditor user={u} onChange={replace} disabled={!canEditUser(me, u)} />
                    <div>
                      <div>{u.displayName}</div>
                      <div className="hint">@{u.username}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <CapabilityPreview user={u} />
                </td>
                <td>{u.disabled ? <span className="badge danger">{t('Gesperrt')}</span> : <span className="badge">{t('Aktiv')}</span>}</td>
                <td>
                  <button
                    className="icon-btn"
                    aria-label={t('Aktionen für {displayName}', { displayName: u.displayName })}
                    onClick={(e) => {
                      e.stopPropagation();
                      rowMenu(e, u);
                    }}
                  >
                    <MoreHorizontal size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editingUser && (
        <AdminUserDialog
          user={editingUser}
          onClose={() => setEditing(null)}
          onChange={replace}
          onDeleted={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

/** Compact preview of a user's permissions: the first few as badges, the rest as "+N". */
function CapabilityPreview({ user }: { user: UserDTO }) {
  if (user.isAdmin) return <span className="badge accent">{t('Administrator')}</span>;
  const caps = CAPABILITIES.filter((c) => user.capabilities.includes(c));
  if (!caps.length) return <span className="faint">{t('Keine')}</span>;
  const shown = caps.slice(0, 3);
  return (
    <div className="row wrap badge-row" title={caps.map((c) => t(CAPABILITY_LABELS[c])).join(', ')}>
      {shown.map((c) => (
        <span key={c} className="badge">
          {t(CAPABILITY_SHORT[c])}
        </span>
      ))}
      {caps.length > shown.length && <span className="badge">+{caps.length - shown.length}</span>}
    </div>
  );
}

function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { user: me } = useApp();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={t('Benutzer anlegen')} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api.createUser({ username, password, displayName: displayName || undefined, isAdmin });
            toast(t('Benutzer {username} angelegt', { username }), 'success');
            onCreated();
          } catch (err) {
            toastError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="modal-body">
          <div className="field">
            <label htmlFor="nu">{t('Benutzername')}</label>
            <input id="nu" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoCapitalize="none" />
          </div>
          <div className="field">
            <label htmlFor="nd">{t('Anzeigename')}</label>
            <input id="nd" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="npw">{t('Startpasswort')}</label>
            <input id="npw" className="input" type="text" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
            <span className="hint">{t('Mindestens 8 Zeichen. Neue Benutzer kommen in die Standardgruppe und bekommen ihre Rechte.')}</span>
          </div>
          {me?.isAdmin && <ToggleSetting name={t('Administrator')} desc={t('Administratoren haben alle Rechte.')} checked={isAdmin} onChange={setIsAdmin} />}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || !username || password.length < 8}>
            {t('Anlegen')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

/** Administration → Server: every change saves instantly (2.18.1, U-1). */
function ServerTab({ onOpenGroup }: { onOpenGroup: (id: string) => void }) {
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const loadSettings = () => {
    setFailed(false);
    api
      .settings()
      .then(setSettings)
      .catch((e) => {
        toastError(e);
        setFailed(true);
      });
  };
  const [groups, setGroups] = useState<GroupDTO[]>([]);
  const { setInfo } = useApp();
  const accentTimer = useRef<number | undefined>(undefined);
  /** The colour waiting for its debounced save; sent at once when the tab closes before the timer fires. */
  const pendingAccent = useRef<string | null>(null);
  useEffect(() => {
    loadSettings();
    api.adminGroups().then(setGroups).catch(() => {});
    return () => {
      window.clearTimeout(accentTimer.current);
      const defaultAccent = pendingAccent.current;
      if (defaultAccent === null) return;
      api
        .updateSettings({ defaultAccent })
        .then((s) => {
          const info = useApp.getState().info;
          if (info) useApp.getState().setInfo({ ...info, accent: s.defaultAccent });
        })
        .catch(toastError);
    };
  }, []);
  if (!settings) return failed ? <LoadFailed onRetry={loadSettings} /> : <SettingsPageSkeleton groups={[4, 4]} className="admin-skel" />;
  /** Optimistic; on an error the settings are loaded again from the server. */
  const save = async (patch: Partial<ServerSettings>): Promise<boolean> => {
    setSettings((cur) => (cur ? { ...cur, ...patch } : cur));
    try {
      const s = await api.updateSettings(patch);
      setSettings(s);
      const info = useApp.getState().info;
      if (info) setInfo({ ...info, serverName: s.serverName, showNameOnLogin: s.showNameOnLogin, showNameInHeader: s.showNameInHeader, invitesEnabled: s.invitesEnabled, accent: s.defaultAccent, galaxyView: s.galaxyView, galaxyShape: s.galaxyShape, galaxyLowPerf: s.galaxyLowPerf, defaultAppTheme: s.defaultAppTheme, linkPreviews: s.linkPreviews });
      return true;
    } catch (err) {
      toastError(err);
      api.settings().then(setSettings).catch(() => {});
      return false;
    }
  };
  // The colour field reports every step while dragging: save once it rests.
  const setAccent = (defaultAccent: string) => {
    setSettings((cur) => (cur ? { ...cur, defaultAccent } : cur));
    window.clearTimeout(accentTimer.current);
    pendingAccent.current = defaultAccent;
    accentTimer.current = window.setTimeout(() => {
      pendingAccent.current = null;
      void save({ defaultAccent });
    }, 400);
  };
  const defaultGroup = groups.find((g) => g.id === settings.defaultGroupId) ?? null;
  return (
    <div className="admin-settings">
      <SettingsHeading>{t('Name und Symbol')}</SettingsHeading>
      <TextSetting name={t('Servername')} value={settings.serverName} maxLength={64} validate={(v) => !!v.trim()} onChange={(serverName) => save({ serverName: serverName.trim() })} />
      <ToggleSetting name={t('Auf der Anmeldeseite anzeigen')} checked={settings.showNameOnLogin} onChange={(showNameOnLogin) => void save({ showNameOnLogin })} />
      <ToggleSetting name={t('In der Kopfzeile der Startseite anzeigen')} checked={settings.showNameInHeader} onChange={(showNameInHeader) => void save({ showNameInHeader })} />
      <ServerIconField />
      <SettingsHeading>{t('Aussehen')}</SettingsHeading>
      <SettingItem
        name={t('Serverfarbe')}
        desc={t('Neue Benutzer bekommen diese Farbe als Akzentfarbe (sie können sie in ihren Einstellungen ändern). Die Anmeldeseite zeigt sie allen, die noch nicht angemeldet waren. Bestehende Benutzer behalten ihre Farbe.')}
        wide
      >
        <AccentPicker value={settings.defaultAccent} defaultLabel={settings.defaultAppTheme === 'space' ? 'Keine (Violett)' : 'Keine (Standard)'} onChange={setAccent} />
      </SettingItem>
      <SegmentedSetting
        name={t('Standard-Theme')}
        desc={t('Für alle, die noch kein eigenes Theme gewählt haben. Wer selbst eines gewählt hat, behält es.')}
        value={settings.defaultAppTheme}
        options={themeOptions()}
        onChange={(defaultAppTheme) => void save({ defaultAppTheme })}
      />
      <SegmentedSetting
        name={t('Galaxie der Anmeldeseite')}
        desc={t('Die Ansicht hinter der Anmeldung. Besucher können oben links in die andere Ansicht wechseln, Knoten ziehen und den Graphen erkunden.')}
        value={settings.galaxyView}
        options={[
          { value: 'full', label: t('Voll'), title: t('Voll (ganze Ansicht)') },
          { value: 'zoom', label: t('Zoom'), title: t('Zoom (Ausschnitt mit Namen)') },
        ]}
        onChange={(galaxyView) => void save({ galaxyView })}
      />
      {settings.defaultAppTheme === 'space' && (
        <SelectSetting
          name={t('Form der Galaxie')}
          desc={t('Standard für die Galaxie der Anmeldung und die Graph-Ansicht im Space-Theme. Benutzer können sie in ihren Einstellungen unter „Graph-Ansicht“ ändern.')}
          value={settings.galaxyShape}
          options={GALAXY_SHAPES.map((s) => [s, galaxyShapeLabel(s)] as [GalaxyShape, string])}
          onChange={(galaxyShape) => void save({ galaxyShape })}
        />
      )}
      <ToggleSetting
        name={t('Leistungsmodus (weniger Effekte)')}
        desc={t('Reduziert Animationen, Glüheffekte und Drehungen – für schwache Geräte.')}
        checked={settings.galaxyLowPerf}
        onChange={(galaxyLowPerf) => void save({ galaxyLowPerf })}
      />
      <SettingsHeading>{t('Datenschutz')}</SettingsHeading>
      <ToggleSetting
        name={t('Link-Vorschau erlauben')}
        desc={t('Steht ein Web-Link allein in einer Zeile, holt der Server Titel, Bild und Beschreibung der Seite und zeigt eine Karte (Benutzer können das für sich abschalten). Aus: keine Karten, der Server ruft keine fremden Seiten dafür ab.')}
        checked={settings.linkPreviews}
        onChange={(linkPreviews) => void save({ linkPreviews })}
      />
      {/* 2.26 (T4): X posts with numbers and pictures through a third party, else X's own embed. */}
      {settings.linkPreviews && (
        <ToggleSetting
          name={t('X-Beiträge über fxtwitter abrufen')}
          desc={t('Zeigt bei Links zu X (Twitter) Likes, Reposts, Antworten und Bilder. Dafür geht die Adresse des Beitrags an den inoffiziellen Dienst api.fxtwitter.com. Aus: nur Text, Autor und Datum über X selbst.')}
          checked={settings.linkPreviewsX}
          onChange={(linkPreviewsX) => void save({ linkPreviewsX })}
        />
      )}
      {/* 2.25 (E7): retention of Administration → Protokoll; AUDIT_RETENTION_DAYS caps it. */}
      <NumberSetting
        name={t('Protokoll aufbewahren')}
        desc={t('Tage, die Einträge unter Protokoll › Ereignisse bleiben; ältere werden stündlich gelöscht. 0 = unbegrenzt. Die Umgebungsvariable AUDIT_RETENTION_DAYS kann das begrenzen.')}
        value={settings.auditRetentionDays}
        min={0}
        max={36500}
        unit={t('Tage')}
        onChange={(auditRetentionDays) => void save({ auditRetentionDays })}
      />
      {/* 2.30 (D): text in pictures for the search. */}
      <OcrSettings settings={settings} save={save} />
      {/* 2.25: the default group replaces "Standardrechte für neue Benutzer" (preview variant A, without the info box). */}
      <SettingsHeading>{t('Neue Benutzer')}</SettingsHeading>
      <SettingItem name={t('Standardgruppe')} desc={t('Wer eingeladen oder unter Benutzer angelegt wird, kommt in diese Gruppe und bekommt ihre Rechte, ihr KI-Kontingent und ihre Freigaben. Bestehende Benutzer ändert das nicht.')}>
        <select className="input" aria-label={t('Standardgruppe für neue Benutzer')} value={settings.defaultGroupId ?? ''} onChange={(e) => void save({ defaultGroupId: e.target.value || null })}>
          <option value="">{t('Keine (Rechte nur persönlich)')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {tn(g.members.length, '{name} (1 Mitglied)', '{name} ({n} Mitglieder)', { name: g.name })}
            </option>
          ))}
        </select>
      </SettingItem>
      {defaultGroup && (
        <p className="setting-desc srv-link">
          <Users size={13} />
          <span>
            {fillNodes(t('Was die Gruppe darf, stellst du unter {link} ein.'), {
              link: (
                <button type="button" className="link-btn" onClick={() => onOpenGroup(defaultGroup.id)}>
                  {t('Gruppen › {name}', { name: defaultGroup.name })}
                </button>
              ),
            })}
          </span>
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

/** Custom server icon: replaces the default logo on the login page, in the header and as favicon. */
function ServerIconField() {
  const { info, setInfo } = useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const iconVersion = info?.iconVersion ?? 0;
  const apply = (v: number) => {
    const cur = useApp.getState().info;
    if (cur) setInfo({ ...cur, iconVersion: v });
  };
  return (
    <SettingItem name={t('Server-Symbol')} desc={t('PNG, JPEG oder WebP, max. 2 MB. Beliebiges Seitenverhältnis; die Höhe wird automatisch begrenzt.')} wide>
      <div className="icon-preview">
        <Logo size={44} customHeight={72} />
      </div>
      <div className="row">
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
              apply(await api.uploadIcon(f));
              toast(t('Server-Symbol aktualisiert'), 'success');
            } catch (err) {
              toastError(err);
            }
          }}
        />
        <button type="button" className="btn small" onClick={() => fileRef.current?.click()}>
          <ImagePlus size={14} /> {t('Symbol hochladen')}
        </button>
        {iconVersion > 0 && (
          <button type="button" className="btn small ghost" onClick={() => api.removeIcon().then(apply).catch(toastError)}>
            {t('Standardsymbol verwenden')}
          </button>
        )}
      </div>
    </SettingItem>
  );
}

function VaultsTab() {
  const [vaults, setVaults] = useState<VaultDTO[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Admins see all vaults for housekeeping, but can only open vaults they are a member of.
  const load = () =>
    api
      .allVaults()
      .then((v) => {
        setVaults(v);
        setFailed(false);
      })
      .catch((e) => {
        toastError(e);
        setFailed(true);
      });
  useEffect(() => {
    void load();
  }, []);
  if (!vaults && failed) return <LoadFailed onRetry={() => void load()} />;
  if (vaults?.length === 0) return <EmptyState icon={<Database size={22} />} title={t('Noch keine Vaults auf diesem Server.')} />;
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>{t('Vault')}</th>
            <th>{t('ID')}</th>
            <th>{t('Besitzer')}</th>
            <th>{t('Mitglieder')}</th>
            <th>{t('Geändert')}</th>
            <th />
          </tr>
        </thead>
        <tbody aria-busy={!vaults || undefined}>
          {!vaults && <SkeletonTableRows cols={6} rows={3} />}
          {(vaults ?? []).map((v) => (
            <tr key={v.id}>
              <td>
                {v.name}
                {v.description && <div className="hint">{v.description}</div>}
              </td>
              <td>
                <div className="row tight">
                  <code className="vault-id">{v.id}</code>
                  <button className="icon-btn" title={t('ID kopieren')} aria-label={t('ID von {name} kopieren', { name: v.name })} onClick={() => navigator.clipboard?.writeText(v.id).then(() => toast(t('ID kopiert'), 'success'))}>
                    <Copy size={13} />
                  </button>
                </div>
              </td>
              <td>{v.owner.displayName}</td>
              <td>{v.memberCount}</td>
              <td>{relativeTime(v.updatedAt)}</td>
              <td>
                <button
                  className="icon-btn"
                  title={t('Löschen')}
                  aria-label={t('Vault {name} löschen', { name: v.name })}
                  onClick={async () => {
                    if (!(await confirm({ title: t('Vault löschen?'), message: t('„{name}“ und alle Notizen darin werden endgültig gelöscht.', { name: v.name }), okLabel: t('Löschen'), danger: true }))) return;
                    await api.deleteVault(v.id).catch(toastError);
                    void load();
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ */

// The audit log (Ereignisse, Geplante Aufgaben) lives in AdminAudit.tsx since 2.25 (E7).
