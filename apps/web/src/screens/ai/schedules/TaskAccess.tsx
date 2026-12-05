import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, Globe, ImageIcon, NotebookPen, NotebookText, Plug, ShieldAlert, ShieldCheck, Sparkles, SquareTerminal, FolderSearch, Wrench } from 'lucide-react';
import { parseToolKey, scheduleToolKind, t, type AiNotePick, type AiScheduleDTO, type AiScheduleInput, type AiScheduleScope, type AiScheduleToolCatalog, type AiScheduleTools, type VaultDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { useSettings } from '../../../lib/settings';
import { Segmented, SettingItem, SettingsHeading, Toggle } from '../../../components/settings-ui';
import { fillNodes } from '../../../components/fill-nodes';
import { useAi } from '../store';
import { NotePicker } from '../FolderKnowledge';
import { scopeText, toolKeyLabel, toolKindText, toolKindTone } from './schedule-text';

type ScopeKind = AiScheduleScope['kind'];
type Save = (p: Partial<AiScheduleInput>) => Promise<boolean>;
type ToolRow = { key: string; label: string; sub: string; kind: ReturnType<typeof scheduleToolKind> };

const READ_TOOLS = new Set(['vault_search', 'vault_read', 'vault_list']);

/**
 * The tab "Zugriff" of a scheduled task (2.24, preview section 5, variant A): the scope (all vaults, one vault, one
 * folder, one note – outside it nothing is visible to a run, checked by the server), skills going with every run, the
 * built-in tools as switches and the MCP servers, each with its list "Werkzeuge vorab erlauben …" (the tools that ask
 * first in a chat; ticked ones run without asking, `allowedTools`).
 */
export function TaskAccess({ value, task, save, vaults }: { value: AiScheduleInput; task: AiScheduleDTO | null; save: Save; vaults: VaultDTO[] }) {
  const cfg = useAi((s) => s.config);
  const skills = useAi((s) => s.skills);
  const defaults = useSettings((s) => s.settings.ai);
  const [catalog, setCatalog] = useState<AiScheduleToolCatalog | null>(null);
  const skillKey = value.skills.join(',');
  // Every built-in tool and MCP server of the user (not only those on by default), with the tools of the chosen skills.
  useEffect(() => {
    let live = true;
    api.aiScheduleTools({ all: true, skills: value.skills }).then(
      (c) => live && setCatalog(c),
      () => live && setCatalog({ tools: [], always: [] }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skillKey]);
  const vaultName = (id: string) => vaults.find((v) => v.id === id)?.name;
  const allowed = value.allowedTools;
  const tools = value.tools;
  const setTool = (key: keyof AiScheduleTools, on: boolean) => void save({ tools: { ...tools, [key]: on } });
  const toggleAllowed = (key: string, on: boolean) => void save({ allowedTools: on ? [...allowed, key] : allowed.filter((k) => k !== key) });

  // The tools that ask first – and allowed keys the catalog does not list now (one vault only, a tool that is off):
  // by the row they belong to, so they stay visible and can be taken back.
  const listed = new Set((catalog?.tools ?? []).map((x) => x.key));
  const entries: (ToolRow & { source: string; tool: string })[] = [
    ...(catalog?.tools ?? []).map((x) => ({ key: x.key, label: toolKeyLabel(x.key, vaultName, x.sourceName), sub: x.tool, kind: x.kind, source: x.source, tool: x.tool })),
    ...(catalog ? allowed.filter((k) => !listed.has(k)).map((k) => ({ key: k, label: toolKeyLabel(k, vaultName), sub: parseToolKey(k).tool, kind: scheduleToolKind(k), source: parseToolKey(k).source, tool: parseToolKey(k).tool })) : []),
  ];
  const grouped = new Set<string>();
  const group = (match: (source: string, tool: string) => boolean): ToolRow[] => {
    const rows = entries.filter((x) => match(x.source, x.tool));
    for (const r of rows) grouped.add(r.key);
    return rows;
  };
  const builtIns: { key: keyof AiScheduleTools; icon: ReactNode; name: string; desc: string; on: boolean; off: boolean; rows: ToolRow[] }[] = [
    { key: 'vault', icon: <NotebookText size={15} />, name: t('Vault lesen'), desc: t('suchen und lesen im Bereich'), on: tools.vault ?? defaults.toolsVault !== false, off: !cfg?.tools?.vault, rows: group((s, tl) => s === 'vault' && READ_TOOLS.has(tl)) },
    { key: 'vaultWrite', icon: <NotebookPen size={15} />, name: t('Vault schreiben'), desc: t('Notizen im Bereich anlegen und ändern'), on: (tools.vault ?? defaults.toolsVault !== false) && tools.vaultWrite !== false, off: !cfg?.tools?.vault || !(tools.vault ?? defaults.toolsVault !== false), rows: group((s, tl) => s === 'vault' && !READ_TOOLS.has(tl)) },
    { key: 'code', icon: <SquareTerminal size={15} />, name: t('Code'), desc: t('Python in der Sandbox'), on: tools.code ?? defaults.toolsCode !== false, off: !cfg?.tools?.code, rows: group((s) => s === 'code') },
    { key: 'web', icon: <Globe size={15} />, name: t('Websuche'), desc: t('aktuelle Infos aus dem Netz'), on: !!tools.web, off: !cfg?.webSearch, rows: [] },
    { key: 'images', icon: <ImageIcon size={15} />, name: t('Bilder'), desc: t('mit dem Bildmodell erzeugen'), on: tools.images ?? defaults.toolsImages !== false, off: !cfg?.imageGen?.tool, rows: group((s) => s === 'images') },
    { key: 'files', icon: <FolderSearch size={15} />, name: t('Dateien'), desc: t('Bibliothek „Dateien“ durchsuchen und lesen'), on: tools.files ?? (value.scope.kind === 'all' && defaults.toolsFiles !== false), off: !cfg?.files?.enabled, rows: group((s) => s === 'files') },
  ];
  const servers = cfg?.mcp?.servers ?? [];
  // A narrow scope: none by default (S-135, the server offers only chosen ones then).
  const mcpOn = (id: string, defaultOn: boolean) => (value.mcp ? value.mcp.includes(id) : defaultOn && value.scope.kind === 'all');
  const setMcp = (id: string, on: boolean) => {
    const current = servers.filter((s) => mcpOn(s.id, s.defaultOn)).map((s) => s.id);
    void save({ mcp: on ? [...new Set([...current, id])] : current.filter((x) => x !== id) });
  };
  const mcpRows = servers.map((s) => ({ server: s, rows: group((src) => src === `mcp:${s.id}`), total: [...(catalog?.tools ?? []), ...(catalog?.always ?? [])].filter((x) => x.key.startsWith(`mcp:${s.id}:`)).length }));
  // Everything else that asks first (skill scripts …).
  const others = entries.filter((x) => !grouped.has(x.key));
  const usableSkills = skills.filter((k) => k.enabled && k.active);

  return (
    <div className="ai-task-grid ai-access">
      <div>
        <ScopeSection value={value} save={save} vaults={vaults} vaultName={vaultName} />
        {cfg?.skills?.enabled && (
          <>
            <SettingsHeading>{t('Skills')}</SettingsHeading>
            <p className="setting-desc">{t('Gehen bei jedem Lauf mit, als hättest du sie mit /Name aufgerufen.')}</p>
            {usableSkills.length || value.skills.length ? (
              <div className="ai-access-skills" role="group" aria-label={t('Skills')}>
                {usableSkills.map((k) => {
                  const on = value.skills.includes(k.id);
                  return (
                    <button
                      key={k.id}
                      type="button"
                      className={`ai-chip ${on ? 'is-on' : ''}`}
                      aria-pressed={on}
                      title={k.description}
                      disabled={!on && value.skills.length >= 5}
                      onClick={() => void save({ skills: on ? value.skills.filter((x) => x !== k.id) : [...value.skills, k.id] })}
                    >
                      {on && <Sparkles size={13} />}
                      <span>{k.name}</span>
                    </button>
                  );
                })}
                {value.skills
                  .filter((id) => !usableSkills.some((k) => k.id === id))
                  .map((id) => (
                    <button key={id} type="button" className="ai-chip is-on" aria-pressed onClick={() => void save({ skills: value.skills.filter((x) => x !== id) })}>
                      <span>{t('Nicht mehr verfügbar')}</span>
                    </button>
                  ))}
              </div>
            ) : (
              <p className="setting-desc">{t('Noch keine Skills.')}</p>
            )}
          </>
        )}
      </div>
      <div>
        <SettingsHeading>{t('Werkzeuge')}</SettingsHeading>
        <p className="setting-desc">{t('Was ausgeschaltet ist, bekommt die KI bei dieser Aufgabe gar nicht erst angeboten.')}</p>
        {task?.createdBy === 'ai' && !allowed.length && <p className="setting-desc ai-task-ai-hint">{t('Von der KI angelegt: Noch ist kein Werkzeug erlaubt. Erlaube hier, was sie ohne dich benutzen darf, oder nach einem Lauf im Verlauf.')}</p>}
        <div className="ai-access-list">
          {builtIns.map((b) => (
            <div key={b.key} className={`ai-access-mcp ${b.off || !b.on ? 'is-off' : ''}`}>
              <div className={`ai-access-row ${b.off ? 'is-off' : ''}`}>
                {b.icon}
                <span className="ai-access-text">
                  <b>{b.name}</b>
                  <span>{b.off ? t('Vom Admin abgeschaltet') : b.desc}</span>
                </span>
                <Toggle label={b.name} checked={!b.off && b.on} disabled={b.off} onChange={(on) => setTool(b.key, on)} />
              </div>
              {!b.off && b.on && b.rows.length > 0 && <PreAllow name={b.name} rows={b.rows} allowed={allowed} onToggle={toggleAllowed} />}
            </div>
          ))}
        </div>
        {servers.length > 0 && (
          <>
            <SettingsHeading>{t('MCP-Server')}</SettingsHeading>
            <div className="ai-access-list">
              {mcpRows.map(({ server, rows, total }) => {
                const on = mcpOn(server.id, server.defaultOn);
                return (
                  <div key={server.id} className={`ai-access-mcp ${on ? '' : 'is-off'}`} data-mcp={server.id}>
                    <div className="ai-access-row">
                      <Plug size={15} />
                      <span className="ai-access-text">
                        <b>{server.name}</b>
                        <span>{on ? (catalog ? t('{n} Werkzeuge', { n: total }) : t('Werkzeuge werden geladen …')) : t('für diese Aufgabe aus')}</span>
                      </span>
                      <Toggle label={server.name} checked={on} onChange={(v) => setMcp(server.id, v)} />
                    </div>
                    {on && rows.length > 0 && <PreAllow name={server.name} rows={rows} allowed={allowed} onToggle={toggleAllowed} />}
                  </div>
                );
              })}
            </div>
          </>
        )}
        {others.length > 0 && (
          <>
            <SettingsHeading>{t('Weitere Werkzeuge')}</SettingsHeading>
            <div className="ai-access-list">
              <div className="ai-access-mcp">
                <div className="ai-access-row">
                  <Wrench size={15} />
                  <span className="ai-access-text">
                    <b>{t('Skripte und andere')}</b>
                    <span>{t('Werkzeuge, die im Chat nachfragen')}</span>
                  </span>
                </div>
                <PreAllow name={t('Weitere Werkzeuge')} rows={others} allowed={allowed} onToggle={toggleAllowed} />
              </div>
            </div>
          </>
        )}
        {!catalog && <p className="setting-desc">{t('Werkzeuge werden geladen …')}</p>}
        <p className="setting-desc ai-task-always">{t('Vorab erlaubt heißt: läuft ohne Nachfrage. Alles andere lehnt ein Lauf ab und markiert sich mit „braucht dich“.')}</p>
      </div>
    </div>
  );
}

/** "Vorab erlaubt: n von m" with the list to tick ("Werkzeuge vorab erlauben …"), folded until asked for. */
function PreAllow({ name, rows, allowed, onToggle }: { name: string; rows: ToolRow[]; allowed: string[]; onToggle: (key: string, on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const n = rows.filter((r) => allowed.includes(r.key)).length;
  return (
    <>
      <div className="ai-access-pre">
        <span>{fillNodes(t('Vorab erlaubt: {count}'), { count: <b>{t('{n} von {m}', { n, m: rows.length })}</b> })}</span>
        <button type="button" className="link-btn" aria-expanded={open} aria-label={t('Werkzeuge von „{name}“ vorab erlauben', { name })} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {t('Werkzeuge vorab erlauben …')}
        </button>
      </div>
      {open && (
        <div className="ai-task-tools ai-access-tools">
          {rows.map((r) => (
            <label key={r.key} className="ai-task-tool">
              <input type="checkbox" checked={allowed.includes(r.key)} onChange={(e) => onToggle(r.key, e.target.checked)} />
              <span className="ai-task-tool-text">
                <b>{r.label}</b>
                <span>{r.sub}</span>
              </span>
              <span className={`iu-badge ${toolKindTone(r.kind)}`}>{toolKindText(r.kind)}</span>
            </label>
          ))}
        </div>
      )}
    </>
  );
}

/** "Bereich": all vaults, one vault (select), one folder or one note (the note picker). */
function ScopeSection({ value, save, vaults, vaultName }: { value: AiScheduleInput; save: Save; vaults: VaultDTO[]; vaultName: (id: string) => string | undefined }) {
  const scope = value.scope;
  const [picking, setPicking] = useState<'folder' | 'note' | null>(null);
  const triggerVault = value.trigger.kind !== 'time' ? value.trigger.vaultId : null;
  const firstVault = (scope.kind !== 'all' ? scope.vaultId : null) ?? triggerVault ?? vaults[0]?.id ?? '';
  const choose = (kind: ScopeKind) => {
    if (kind === 'all') return void save({ scope: { kind: 'all' } });
    if (kind === 'vault') return firstVault ? void save({ scope: { kind: 'vault', vaultId: firstVault } }) : undefined;
    setPicking(kind);
  };
  const picked = (p: AiNotePick) => {
    setPicking(null);
    void save({ scope: { kind: p.kind === 'folder' ? 'folder' : 'note', vaultId: p.vaultId, path: p.path } });
  };
  const where = scopeText(scope, vaultName);
  return (
    <>
      <SettingsHeading>{t('Bereich')}</SettingsHeading>
      <p className="setting-desc">{t('Worauf die Aufgabe zugreifen darf.')}</p>
      <Segmented<ScopeKind>
        label={t('Bereich')}
        className="ai-access-scope"
        value={scope.kind}
        options={[
          { value: 'all', label: t('Alle meine Vaults') },
          { value: 'vault', label: t('Ein Vault') },
          { value: 'folder', label: t('Ein Ordner') },
          { value: 'note', label: t('Eine Notiz') },
        ]}
        onChange={choose}
      />
      {scope.kind === 'vault' && (
        <SettingItem name={t('Vault')} htmlFor="ai-task-scope-vault">
          <select id="ai-task-scope-vault" className="input small" value={scope.vaultId} onChange={(e) => void save({ scope: { kind: 'vault', vaultId: e.target.value } })}>
            {!vaults.some((v) => v.id === scope.vaultId) && <option value={scope.vaultId}>{t('Nicht mehr verfügbar')}</option>}
            {vaults.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </SettingItem>
      )}
      {(scope.kind === 'folder' || scope.kind === 'note') && (
        <SettingItem name={scope.kind === 'folder' ? t('Ordner') : t('Notiz')} desc={scope.kind === 'folder' ? t('Mit Unterordnern.') : undefined}>
          <button type="button" className="btn small ai-access-pick" title={where} onClick={() => setPicking(scope.kind as 'folder' | 'note')}>
            {scope.kind === 'folder' ? <Folder size={14} /> : <FileText size={14} />}
            {/* A long vault name shortens first; the folder or note itself stays readable (R2-U). */}
            {where.includes(' / ') ? (
              <>
                <span className="ai-access-pick-vault">{where.slice(0, where.indexOf(' / '))}</span>
                <span className="ai-access-pick-path">{where.slice(where.indexOf(' / '))}</span>
              </>
            ) : (
              <span className="ai-access-pick-vault">{where}</span>
            )}
          </button>
          <button type="button" className="btn ghost small" onClick={() => setPicking(scope.kind as 'folder' | 'note')}>
            {t('Ändern …')}
          </button>
        </SettingItem>
      )}
      <div className="ai-task-summary ai-access-note">
        {scope.kind === 'all' ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}
        <span>
          {scope.kind === 'all'
            ? t('Die Aufgabe sieht alle Vaults, die du lesen kannst. Für Notiz-Auslöser in geteilten Vaults ist ein engerer Bereich sicherer.')
            : fillNodes(t('{strong}: Suche, Lesen, Schreiben und Notiz-Links enden an der Grenze „{where}“.'), { strong: <b>{t('Alles außerhalb des Bereichs ist für die Aufgabe unsichtbar')}</b>, where })}
        </span>
      </div>
      {picking && <NotePicker added={[]} only={picking} title={picking === 'folder' ? t('Ordner wählen') : t('Notiz wählen')} onClose={() => setPicking(null)} onPick={picked} />}
    </>
  );
}
