import { useEffect, useState } from 'react';
import {
  AppWindow,
  Bot,
  Database,
  FolderSearch,
  Globe,
  Image as ImageIcon,
  Info,
  KeyRound,
  LayoutDashboard,
  Lock,
  NotebookPen,
  NotebookText,
  Plug,
  Plus,
  Sparkles,
  SquareTerminal,
  Star,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  AI_TOOL_FAMILIES,
  AI_TOOL_FAMILY_LABELS,
  CAPABILITY_LABELS,
  GROUP_CAPABILITIES,
  MEMBER_ROLES,
  VAULT_ROLE_LABELS,
  type AiServerSettings,
  type AiToolFamily,
  type GroupDTO,
  type GroupConnectionAccessDTO,
  type GroupModelAccessDTO,
  type GroupPolicyDTO,
  type GroupPolicyPatch,
  type MemberRole,
  type UserSummary,
  type VaultDTO,
  t,
} from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError, useApp } from '../lib/store';
import { Avatar, confirm, EmptyState, prompt, Skeleton } from '../components/ui';
import { moveIndex, useReorder } from '../lib/reorder';
import { Segmented, SettingItem, SettingsHeading, Toggle, ToggleSetting } from '../components/settings-ui';

type GroupPanel = 'members' | 'rights' | 'ai' | 'vaults';

const FAMILY_ICONS: Record<AiToolFamily, React.ReactNode> = {
  code: <SquareTerminal size={15} />,
  vault: <NotebookText size={15} />,
  vaultWrite: <NotebookPen size={15} />,
  web: <Globe size={15} />,
  images: <ImageIcon size={15} />,
  files: <FolderSearch size={15} />,
  mcp: <Plug size={15} />,
  skills: <Sparkles size={15} />,
  ui: <LayoutDashboard size={15} />,
  apps: <AppWindow size={15} />,
  subagent: <Bot size={15} />,
};

/** Whether the admin switched a family off for everyone (then it stays off, whatever a group says). */
function globallyOff(s: AiServerSettings, f: AiToolFamily): boolean {
  switch (f) {
    case 'code':
      return !s.tools.codeEnabled;
    case 'vault':
      return !s.tools.vaultEnabled;
    case 'vaultWrite':
      return !s.tools.vaultEnabled || s.tools.vaultWriteEnabled === false;
    case 'web':
      return !s.webSearch.enabled;
    case 'images':
      return !s.imageGen.enabled;
    case 'files':
      return !s.files.enabled;
    case 'mcp':
      return !s.mcp.enabled;
    case 'skills':
      return !s.skills.enabled;
    case 'ui':
      return !s.tools.uiEnabled;
    case 'apps':
      return !s.tools.appsEnabled;
    case 'subagent':
      return false;
  }
}

/**
 * Administration → user groups (2.25, preview variant A): the list with the default group's star and the member
 * count, the detail with the tabs members, rights, AI (quota, tools, models) and vaults.
 */
export function GroupsTab({ focus }: { focus?: string | null }) {
  const me = useApp((s) => s.user)!;
  const [groups, setGroups] = useState<GroupDTO[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [ownVaults, setOwnVaults] = useState<VaultDTO[]>([]);
  const [selected, setSelected] = useState<string | null>(focus ?? null);
  const [panel, setPanel] = useState<GroupPanel>('members');
  // 2.25.1 (B): placeholders until the first answer, not "Noch keine Gruppen." for a moment.
  const [loaded, setLoaded] = useState(false);

  const load = async () => {
    try {
      const [g, u, v] = await Promise.all([api.adminGroups(), api.userDirectory(), api.vaults()]);
      setGroups(g);
      setUsers(u);
      setOwnVaults(v.filter((x) => x.role === 'owner' && x.owner.id === me.id));
      setSelected((cur) => (cur && g.some((x) => x.id === cur) ? cur : (g.find((x) => x.isDefault)?.id ?? g[0]?.id ?? null)));
    } catch (e) {
      toastError(e);
    }
    setLoaded(true);
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (focus) setSelected(focus);
  }, [focus]);

  const update = (g: GroupDTO) => setGroups((list) => list.map((x) => (x.id === g.id ? { ...g, isDefault: x.isDefault } : x)));
  /** Groups are dragged like the vault cards (2.25.1, Paket A); the order is stored on the server (`group_order`). */
  const saveOrder = (next: GroupDTO[]) => {
    const before = groups;
    setGroups(next);
    api.reorderGroups(next.map((g) => g.id)).catch((e) => {
      setGroups(before);
      toastError(e);
    });
  };
  const reorder = useReorder({ axis: 'y', ignore: 'input, textarea, select, a', onReorder: (from, to) => saveOrder(moveIndex(groups, from, to)) });
  const group = groups.find((g) => g.id === selected) ?? null;
  const tabs: [GroupPanel, string, number | null][] = [
    ['members', t('Mitglieder'), group?.members.length ?? 0],
    ['rights', t('Rechte'), null],
    ['ai', t('KI'), null],
    ['vaults', t('Vaults'), group?.vaults.length ?? 0],
  ];

  return (
    <div className="groups-layout">
      <div className="groups-list" ref={reorder.ref}>
        <button
          className="btn primary groups-new"
          onClick={async () => {
            const name = await prompt({ title: t('Neue Benutzergruppe'), label: t('Name'), okLabel: t('Erstellen') });
            if (!name) return;
            try {
              const g = await api.createGroup(name);
              // Where the server puts it: last once an order was set, else by name.
              setGroups(await api.adminGroups().catch(() => [...groups, g]));
              setSelected(g.id);
            } catch (e) {
              toastError(e);
            }
          }}
        >
          <Plus size={15} /> {t('Gruppe erstellen')}
        </button>
        {!loaded && <Skeleton variant="rows" count={2} height={36} className="groups-skel" />}
        {loaded && groups.length === 0 && <EmptyState compact icon={<Users size={20} />} title={t('Noch keine Gruppen.')} />}
        {groups.map((g) => (
          <button
            key={g.id}
            className={`group-item ${g.id === selected ? 'active' : ''}`}
            data-reorder-key={g.id}
            title={t('Ziehen zum Sortieren · Alt+↑/↓')}
            onClick={() => setSelected(g.id)}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
              e.preventDefault();
              const i = groups.indexOf(g);
              const j = i + (e.key === 'ArrowUp' ? -1 : 1);
              if (j < 0 || j >= groups.length) return;
              reorder.animate(() => saveOrder(moveIndex(groups, i, j)));
            }}
          >
            <Users size={15} />
            <span className="group-item-name">{g.name}</span>
            {g.isDefault && (
              <span className="grp-default" title={t('Standardgruppe für neue Benutzer')} aria-label={t('Standardgruppe')}>
                <Star size={13} fill="currentColor" />
              </span>
            )}
            <span className="faint grp-count" title={t('{n} Mitglieder', { n: g.members.length })}>
              {g.members.length}
            </span>
          </button>
        ))}
        {groups.some((g) => g.isDefault) && (
          <p className="hint grp-list-hint">
            <Star size={12} /> {t('Neue Benutzer kommen in die Standardgruppe.')}
          </p>
        )}
      </div>

      {!loaded && (
        <div className="groups-detail groups-detail-skel" aria-hidden="true">
          <Skeleton label={false} width={160} height={18} />
          <Skeleton variant="rows" count={3} label={false} />
        </div>
      )}
      {group && (
        <div className="groups-detail">
          <div className="row groups-detail-head">
            <h3 className="admin-list-title">{group.name}</h3>
            {group.isDefault ? (
              <span className="badge accent">
                <Star size={11} fill="currentColor" />
                &nbsp;{t('Standardgruppe')}
              </span>
            ) : (
              me.isAdmin && (
                <button
                  className="btn small"
                  title={t('Neue Benutzer kommen in diese Gruppe')}
                  onClick={async () => {
                    try {
                      await api.updateSettings({ defaultGroupId: group.id });
                      setGroups((list) => list.map((x) => ({ ...x, isDefault: x.id === group.id })));
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  <Star size={14} /> {t('Als Standard')}
                </button>
              )
            )}
            <button
              className="btn small"
              onClick={async () => {
                const name = await prompt({ title: t('Gruppe umbenennen'), label: t('Name'), value: group.name, okLabel: t('Speichern') });
                if (name) await api.updateGroup(group.id, { name }).then(update).catch(toastError);
              }}
            >
              {t('Umbenennen')}
            </button>
            <button
              className="btn small danger solid"
              disabled={group.isDefault}
              title={group.isDefault ? t('Erst eine andere Gruppe als Standard wählen') : undefined}
              onClick={async () => {
                if (!(await confirm({ title: t('Gruppe löschen?'), message: t('Alle Mitglieder verlieren den Zugriff, den sie über „{name}“ hatten.', { name: group.name }), okLabel: t('Löschen'), danger: true }))) return;
                await api.deleteGroup(group.id).catch(toastError);
                setSelected(null);
                void load();
              }}
            >
              <Trash2 size={14} /> {t('Löschen')}
            </button>
          </div>
          {group.isDefault && (
            <div className="ai-task-summary">
              <Star size={14} />
              <span>
                <b>{t('Standardgruppe:')}</b> {t('Wer eingeladen oder unter Benutzer angelegt wird, kommt automatisch hierher. Löschen geht erst, wenn eine andere Gruppe Standard ist.')}
              </span>
            </div>
          )}

          <div className="tabs grp-tabs" role="tablist" aria-label={t('Gruppe')}>
            {tabs.map(([id, label, n]) => (
              <button key={id} type="button" role="tab" aria-selected={panel === id} className={panel === id ? 'active' : ''} onClick={() => setPanel(id)}>
                {label}
                {n !== null && <span className="badge">{n}</span>}
              </button>
            ))}
          </div>

          {panel === 'members' && <MembersPanel group={group} groups={groups} users={users} onChange={update} />}
          {panel === 'rights' && <PolicyPanels key={`r-${group.id}`} group={group} part="rights" />}
          {panel === 'ai' && <PolicyPanels key={`a-${group.id}`} group={group} part="ai" />}
          {panel === 'vaults' && <VaultsPanel group={group} ownVaults={ownVaults} onChange={update} />}
        </div>
      )}
    </div>
  );
}

function MembersPanel({ group, groups, users, onChange }: { group: GroupDTO; groups: GroupDTO[]; users: UserSummary[]; onChange: (g: GroupDTO) => void }) {
  return (
    <div role="tabpanel">
      <AddMember group={group} users={users} onChange={onChange} />
      {group.members.length === 0 && <EmptyState compact icon={<Users size={20} />} title={t('Noch keine Mitglieder.')} />}
      {group.members.map((m) => {
        const others = groups.filter((g) => g.id !== group.id && g.members.some((x) => x.id === m.id)).map((g) => g.name);
        return (
          <div key={m.id} className="list-item">
            <Avatar id={m.id} name={m.displayName} version={m.avatarVersion} />
            <div className="flex-fill">
              {m.displayName} <span className="hint">@{m.username}</span>
              <div className="hint">{others.length ? t('auch in: {names}', { names: others.join(', ') }) : t('nur hier')}</div>
            </div>
            <button className="icon-btn" aria-label={t('{displayName} aus Gruppe entfernen', { displayName: m.displayName })} onClick={() => api.removeGroupMember(group.id, m.id).then(onChange).catch(toastError)}>
              <Trash2 size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The tabs "Rechte" and "KI": the group's policy (2.25). Changes save at once. */
function PolicyPanels({ group, part }: { group: GroupDTO; part: 'rights' | 'ai' }) {
  const me = useApp((s) => s.user)!;
  const [policy, setPolicy] = useState<GroupPolicyDTO | null>(null);
  const [models, setModels] = useState<GroupModelAccessDTO[]>([]);
  const [connections, setConnections] = useState<GroupConnectionAccessDTO[]>([]);
  const [server, setServer] = useState<AiServerSettings | null>(null);
  useEffect(() => {
    api
      .groupPolicy(group.id)
      .then((r) => {
        setPolicy(r.policy);
        setModels(r.models);
        setConnections(r.connections ?? []);
      })
      .catch(toastError);
    if (me.isAdmin && part === 'ai')
      api
        .aiAdmin()
        .then((r) => setServer(r.settings))
        .catch(() => {});
  }, [group.id, me.isAdmin, part]);
  if (!policy) return null;

  const save = async (patch: GroupPolicyPatch) => {
    const before = policy;
    const { models: _m, connections: _c, ...local } = patch;
    setPolicy({ ...policy, ...local } as GroupPolicyDTO);
    try {
      const r = await api.updateGroupPolicy(group.id, patch);
      setPolicy(r.policy);
      if (me.isAdmin) {
        setModels(r.models);
        setConnections(r.connections ?? []);
      }
    } catch (e) {
      setPolicy(before);
      toastError(e);
    }
  };

  if (part === 'rights') {
    const toggle = (c: (typeof GROUP_CAPABILITIES)[number], on: boolean) => void save({ capabilities: on ? [...new Set([...policy.capabilities, c])] : policy.capabilities.filter((x) => x !== c) });
    return (
      <div role="tabpanel">
        <div className="ai-task-summary">
          <Info size={14} />
          <span>
            <b>{t('Mehrere Gruppen:')}</b> {t('Es gilt das Großzügigste. Rechte und Freigaben aller Gruppen eines Benutzers werden zusammengelegt, beim Kontingent zählt der größte Wert. Ein persönlicher Wert am Benutzer geht vor.')}
          </span>
        </div>
        {GROUP_CAPABILITIES.map((c) => (
          <ToggleSetting
            key={c}
            name={t(CAPABILITY_LABELS[c])}
            checked={policy.capabilities.includes(c)}
            // Group managers who are no admins switch only rights they hold themselves (S-137) and never ai.connections.
            disabled={!me.isAdmin && (!me.capabilities.includes(c) || c === 'ai.connections')}
            onChange={(on) => toggle(c, on)}
          />
        ))}
        <p className="hint grp-admin-only">
          <Lock size={12} /> {t('„Benutzer verwalten“ und „Gruppen erstellen / verwalten / löschen“ vergibt nur ein Administrator, je Person unter Benutzer › Bearbeiten. Eine Gruppe kann sie nicht weitergeben.')}
        </p>
      </div>
    );
  }

  const readOnly = !me.isAdmin;
  const all = policy.aiTools === null;
  const tools = policy.aiTools ?? [...AI_TOOL_FAMILIES];
  const setTool = (f: AiToolFamily, on: boolean) => void save({ aiTools: on ? [...new Set([...tools, f])] : tools.filter((x) => x !== f) });
  return (
    <div role="tabpanel">
      {readOnly && <p className="hint">{t('Kontingent, Werkzeuge und Modelle einer Gruppe ändert nur ein Administrator.')}</p>}
      <SettingsHeading>{t('Dateien und Bilder')}</SettingsHeading>
      <SettingItem
        name={t('Datei-Kontingent')}
        desc={server ? t('Speicher in der Bibliothek „Dateien“ je Mitglied. Leer: Serverwert ({value}).', { value: server.files.libraryMaxMb ? `${server.files.libraryMaxMb} MB` : t('unbegrenzt') }) : t('Speicher in der Bibliothek „Dateien“ je Mitglied. Leer: Serverwert.')}
      >
        <LimitInput label={t('Datei-Kontingent in MB')} unit="MB" value={policy.aiQuotaMb} placeholder={server ? String(server.files.libraryMaxMb || '') : ''} disabled={readOnly} onChange={(aiQuotaMb) => void save({ aiQuotaMb })} />
      </SettingItem>
      <SettingItem name={t('Bilder pro Tag')} desc={server ? t('Leer: Serverwert ({value}).', { value: server.imageGen.dailyLimit || t('unbegrenzt') }) : t('Leer: Serverwert.')}>
        <LimitInput label={t('Bilder pro Tag')} unit={t('Bilder')} value={policy.imageDailyLimit} placeholder={server ? String(server.imageGen.dailyLimit || '') : ''} disabled={readOnly} onChange={(imageDailyLimit) => void save({ imageDailyLimit })} />
      </SettingItem>

      <SettingsHeading>{t('Werkzeuge')}</SettingsHeading>
      <p className="setting-desc">{t('Was hier aus ist, bekommen die Mitglieder nicht angeboten, auch nicht in geplanten Aufgaben und bei /goal. Was der Admin global ausgeschaltet hat, bleibt aus.')}</p>
      <Segmented
        className="grp-tools-mode"
        label={t('Werkzeuge')}
        value={all ? 'all' : 'some'}
        disabled={readOnly}
        options={[
          { value: 'all', label: t('Alle erlaubten') },
          { value: 'some', label: t('Nur ausgewählte') },
        ]}
        onChange={(v) => void save({ aiTools: v === 'all' ? null : [...AI_TOOL_FAMILIES] })}
      />
      <div className={`ai-access-list grp-tools ${all ? 'is-all' : ''}`}>
        {AI_TOOL_FAMILIES.map((f) => {
          const off = server ? globallyOff(server, f) : false;
          return (
            <div key={f} className={`ai-access-row ${off ? 'is-off' : ''}`} data-family={f}>
              {FAMILY_ICONS[f]}
              <span className="ai-access-text">
                <b>{t(AI_TOOL_FAMILY_LABELS[f].name)}</b>
                <span>{off ? t('vom Admin ausgeschaltet (Werkzeuge & Erweiterungen)') : t(AI_TOOL_FAMILY_LABELS[f].desc)}</span>
              </span>
              <Toggle label={t(AI_TOOL_FAMILY_LABELS[f].name)} checked={!off && tools.includes(f)} disabled={off || all || readOnly} onChange={(on) => setTool(f, on)} />
            </div>
          );
        })}
      </div>

      {me.isAdmin && <GroupModelAccess group={group} models={models} connections={connections} save={save} />}
    </div>
  );
}

/**
 * Models and connections ("Endpunkte") of the group's tab "KI" (2.25.1): restricted ones are granted per switch; one that
 * is open to all can be restricted from here ("Einschränken": afterwards only the granted groups and users may use it).
 */
function GroupModelAccess({ group, models, connections, save }: { group: GroupDTO; models: GroupModelAccessDTO[]; connections: GroupConnectionAccessDTO[]; save: (patch: GroupPolicyPatch) => Promise<void> }) {
  const restrict = async (kind: 'model' | 'connection', id: string, name: string) => {
    const ok = await confirm({
      title: kind === 'model' ? t('Modell einschränken?') : t('Verbindung einschränken?'),
      message:
        kind === 'model'
          ? t('„{name}“ ist bisher für alle freigegeben. Danach dürfen es nur noch freigegebene Gruppen und Benutzer verwenden – zunächst nur „{group}“.', { name, group: group.name })
          : t('Die Modelle von „{name}“ sind bisher für alle freigegeben. Danach dürfen sie nur noch freigegebene Gruppen und Benutzer verwenden – zunächst nur „{group}“.', { name, group: group.name }),
      okLabel: t('Einschränken'),
    });
    if (ok) await save(kind === 'model' ? { models: [{ id, granted: true, restrict: true }] } : { connections: [{ id, granted: true, restrict: true }] });
  };
  return (
    <>
      <SettingsHeading>{t('Verbindungen')}</SettingsHeading>
      <p className="setting-desc">{t('Eine eingeschränkte Verbindung gilt für alle ihre Modelle: Die Mitglieder dürfen ein Modell nur verwenden, wenn Verbindung und Modell für sie freigegeben sind.')}</p>
      {connections.length === 0 ? (
        <EmptyState compact icon={<Plug size={20} />} title={t('Noch keine Verbindungen eingeschaltet.')} />
      ) : (
        <div className="ai-access-list grp-connections">
          {connections.map((c) => (
            <div key={c.id} className={`ai-access-row ${c.access === 'all' ? 'is-off' : ''}`} data-connection={c.name}>
              <Plug size={15} />
              <span className="ai-access-text">
                <b>{c.name}</b>
                <span>{c.access === 'all' ? t('{n} Modelle · für alle freigegeben', { n: c.models }) : t('{n} Modelle · eingeschränkt', { n: c.models })}</span>
              </span>
              {c.access === 'all' ? (
                <span className="row grp-access-all">
                  <span className="badge">{t('Alle')}</span>
                  <button className="btn small" type="button" onClick={() => void restrict('connection', c.id, c.name)}>
                    {t('Einschränken')}
                  </button>
                </span>
              ) : (
                <Toggle label={c.name} checked={c.granted} onChange={(granted) => void save({ connections: [{ id: c.id, granted }] })} />
              )}
            </div>
          ))}
        </div>
      )}
      <SettingsHeading>{t('Modelle')}</SettingsHeading>
      <p className="setting-desc">{t('Modelle mit Zugriff „Alle“ sehen alle Benutzer ohnehin. Eingeschränkte Modelle gibst du hier für die Gruppe frei; das ist dieselbe Freigabe wie „Zugriff“ am Modell unter Ask AI › Verbindungen & Modelle.')}</p>
      {models.length === 0 ? (
        <EmptyState compact icon={<Bot size={20} />} title={t('Noch keine Modelle eingeschaltet.')} />
      ) : (
        <div className="ai-access-list grp-models">
          {models.map((m) => (
            <div key={m.id} className={`ai-access-row ${m.access === 'all' ? 'is-off' : ''}`} data-model={m.name}>
              <Bot size={15} />
              <span className="ai-access-text">
                <b>{m.name}</b>
                <span>
                  {m.access === 'all' ? t('{provider} · für alle freigegeben', { provider: m.provider }) : t('{provider} · eingeschränkt', { provider: m.provider })}
                  {m.connectionBlocked && <> · {t('Verbindung nicht freigegeben')}</>}
                </span>
              </span>
              {m.access === 'all' ? (
                <span className="row grp-access-all">
                  <span className="badge">{t('Alle')}</span>
                  <button className="btn small" type="button" onClick={() => void restrict('model', m.id, m.name)}>
                    {t('Einschränken')}
                  </button>
                </span>
              ) : (
                <Toggle label={m.name} checked={m.granted} onChange={(granted) => void save({ models: [{ id: m.id, granted }] })} />
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** A number of MB or pictures; empty = server value (null). Saved on leaving the field or Enter. */
export function LimitInput({ label, unit, value, placeholder, disabled, onChange }: { label: string; unit: string; value: number | null; placeholder?: string; disabled?: boolean; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => setText(value === null ? '' : String(value)), [value]);
  const commit = () => {
    const v = text.trim() === '' ? null : Math.max(0, Math.round(Number(text)));
    if (v !== null && !Number.isFinite(v)) return setText(value === null ? '' : String(value));
    if (v !== value) onChange(v);
  };
  return (
    <span className="row grp-unit">
      <input
        className="input small number-input"
        type="number"
        min={0}
        inputMode="numeric"
        value={text}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <span className="faint">{unit}</span>
    </span>
  );
}

function VaultsPanel({ group, ownVaults, onChange }: { group: GroupDTO; ownVaults: VaultDTO[]; onChange: (g: GroupDTO) => void }) {
  const me = useApp((s) => s.user)!;
  return (
    <div role="tabpanel">
      <RedeemCode group={group} onChange={onChange} />
      {ownVaults.filter((v) => !group.vaults.some((x) => x.id === v.id)).length > 0 && <AddOwnVault group={group} vaults={ownVaults} onChange={onChange} />}
      {group.vaults.length === 0 && <EmptyState compact icon={<Database size={20} />} title={t('Noch keine Vaults zugeordnet.')} />}
      {group.vaults.map((v) => (
        <div key={v.id} className="list-item">
          <div className="flex-fill">
            <div>{v.name}</div>
            <div className="hint">{t('Besitzer: {name}', { name: v.owner.displayName })}</div>
          </div>
          <select className="input role-select" value={v.role} aria-label={t('Rolle für {name}', { name: v.name })} onChange={(e) => api.setGroupVaultRole(group.id, v.id, e.target.value as MemberRole).then(onChange).catch(toastError)}>
            {MEMBER_ROLES.map((r) => (
              // Group managers can only lower the role below what the owner granted.
              <option key={r} value={r} disabled={r === 'editor' && v.maxRole === 'viewer' && v.owner.id !== me.id}>
                {VAULT_ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <button
            className="btn small danger solid"
            onClick={async () => {
              if (!(await confirm({ title: t('Vault entfernen?'), message: t('Die Gruppe „{name}“ verliert den Zugriff auf „{name2}“.', { name: group.name, name2: v.name }), okLabel: t('Entfernen'), danger: true }))) return;
              await api.removeGroupVault(group.id, v.id).then(onChange).catch(toastError);
            }}
          >
            {t('Entfernen')}
          </button>
        </div>
      ))}
    </div>
  );
}

function AddMember({ group, users, onChange }: { group: GroupDTO; users: UserSummary[]; onChange: (g: GroupDTO) => void }) {
  const [userId, setUserId] = useState('');
  const candidates = users.filter((u) => !group.members.some((m) => m.id === u.id));
  return (
    <div className="row list-gap">
      <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label={t('Benutzer zur Gruppe hinzufügen')}>
        <option value="">{t('Benutzer hinzufügen …')}</option>
        {candidates.map((u) => (
          <option key={u.id} value={u.id}>
            {u.displayName} (@{u.username})
          </option>
        ))}
      </select>
      <button
        className="btn"
        disabled={!userId}
        onClick={() =>
          api
            .addGroupMember(group.id, userId)
            .then((g) => {
              onChange(g);
              setUserId('');
            })
            .catch(toastError)
        }
      >
        <UserPlus size={15} /> {t('Hinzufügen')}
      </button>
    </div>
  );
}

function RedeemCode({ group, onChange }: { group: GroupDTO; onChange: (g: GroupDTO) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="row list-gap"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          onChange(await api.redeemShareCode(group.id, code));
          setCode('');
          toast(t('Vault zur Gruppe hinzugefügt'), 'success');
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input className="input mono" placeholder={t('Freigabecode (VSC-XXXX-XXXX-XXXX-XXXX)')} value={code} onChange={(e) => setCode(e.target.value)} aria-label={t('Freigabecode')} autoComplete="off" spellCheck={false} />
      <button className="btn" disabled={busy || code.trim().length < 10}>
        <KeyRound size={15} /> {t('Einlösen')}
      </button>
    </form>
  );
}

function AddOwnVault({ group, vaults, onChange }: { group: GroupDTO; vaults: VaultDTO[]; onChange: (g: GroupDTO) => void }) {
  const [vaultId, setVaultId] = useState('');
  const [role, setRole] = useState<MemberRole>('viewer');
  const options = vaults.filter((v) => !group.vaults.some((x) => x.id === v.id));
  return (
    <div className="row wrap list-gap">
      <select className="input row-field wide" value={vaultId} onChange={(e) => setVaultId(e.target.value)} aria-label={t('Eigenen Vault hinzufügen')}>
        <option value="">{t('Eigenen Vault direkt hinzufügen …')}</option>
        {options.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
      <select className="input row-field" value={role} onChange={(e) => setRole(e.target.value as MemberRole)} aria-label={t('Rolle für eigenen Vault')}>
        {MEMBER_ROLES.map((r) => (
          <option key={r} value={r}>
            {VAULT_ROLE_LABELS[r]}
          </option>
        ))}
      </select>
      <button
        className="btn"
        disabled={!vaultId}
        onClick={() =>
          api
            .addOwnVaultToGroup(group.id, vaultId, role)
            .then((g) => {
              onChange(g);
              setVaultId('');
            })
            .catch(toastError)
        }
      >
        {t('Hinzufügen')}
      </button>
    </div>
  );
}
