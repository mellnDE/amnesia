import { useHeldHeight } from '../../lib/held-height';
import { useEffect, useMemo, useState } from 'react';
import { ClipboardPaste, Lock, LogIn, LogOut, MoreHorizontal, Pencil, Play, Plug, Plus, ScrollText, Trash2, Wrench } from 'lucide-react';
import { t, type AiMcpApproval, type AiMcpAuth, type AiMcpServerDTO, type AiMcpServerInput, type AiMcpTestResult, type AiMcpTransport, type AiMcpUserServer } from '@vault/shared';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';
import { confirm, EmptyState, Modal, openMenu, prompt, Skeleton } from '../../components/ui';
import { NumberSetting, SettingsHeading, ToggleSetting } from '../../components/settings-ui';
import { AccessFields } from './AccessFields';
import { mcpSignIn } from './McpControl';
import { McpToolsDialog } from './McpToolsDialog';
import { loadAi } from './store';

const TRANSPORTS: [AiMcpTransport, string][] = [
  ['http', 'Streamable HTTP'],
  ['sse', 'SSE (älteres Protokoll)'],
  ['stdio', 'Lokales Programm (stdio)'],
];
const AUTHS: [AiMcpAuth, string][] = [
  ['none', 'Keine'],
  ['bearer', 'Token (Bearer)'],
  ['oauth', 'OAuth – eine Anmeldung für alle'],
  ['oauth_user', 'OAuth – jeder meldet sich selbst an'],
];
const APPROVALS: [AiMcpApproval, string][] = [
  ['auto', 'Ohne Rückfrage'],
  ['ask', 'Fragen'],
  ['never', 'Nie'],
];

/** The rules of a tested server in one line ("Ohne Rückfrage: 2 · Fragen: 3 · Aus: 1"); edited in McpToolsDialog (W-14). */
function ruleSummary(tools: AiMcpTestResult['tools']): string {
  const parts = APPROVALS.map(([v, l]) => [t(l), tools.filter((x) => !x.off && x.approval === v).length] as const);
  parts.push([t('Aus'), tools.filter((x) => x.off).length]);
  return parts
    .filter(([, n]) => n > 0)
    .map(([l, n]) => `${l}: ${n}`)
    .join(' · ');
}

/**
 * MCP servers (2.14). `admin`: the global servers (all transports) with access, test with the rules per tool,
 * shared sign-in, log of local servers and import from the JSON of other apps. Users: the servers they may use
 * (signing in where everyone signs in themselves) and – with the right – their own remote servers.
 */
export function McpPanel({ admin = false, onReady }: { admin?: boolean; onReady?: () => void }) {
  const [servers, setServers] = useState<AiMcpServerDTO[] | null>(null);
  const [available, setAvailable] = useState<AiMcpUserServer[]>([]);
  const [canAdd, setCanAdd] = useState(admin);
  const [editing, setEditing] = useState<AiMcpServerDTO | 'new' | null>(null);
  const [toolsOf, setToolsOf] = useState<{ server: AiMcpServerDTO | AiMcpUserServer; mode: 'admin' | 'own' | 'user' } | null>(null);
  const [tests, setTests] = useState<Record<string, AiMcpTestResult | 'busy'>>({});
  const [loadError, setLoadError] = useState(false);
  const held = useHeldHeight(admin ? 'vault.held.mcp.admin' : 'vault.held.mcp', servers === null && !loadError);
  // The page below waits for this list (2.25.1): it is built from top to bottom, nothing moves when the list arrives.
  const ready = servers !== null || loadError;
  useEffect(() => {
    if (ready) onReady?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const [log, setLog] = useState<{ name: string; lines: string[] } | null>(null);
  const load = () =>
    (admin
      ? api.adminAiMcp().then((s) => setServers(s))
      : api.aiMcp().then((r) => {
          setServers(r.own);
          setAvailable(r.servers.filter((s) => s.scope === 'global'));
          setCanAdd(r.canAdd);
        })
    ).then(
      () => setLoadError(false),
      (e) => {
        setLoadError(true);
        toastError(e);
      },
    );
  useEffect(() => {
    void load();
  }, []);
  const refresh = () => {
    void load();
    void loadAi();
  };
  const test = async (s: { id: string }) => {
    setTests((x) => ({ ...x, [s.id]: 'busy' }));
    try {
      const r = await (admin ? api.testAdminAiMcp(s.id) : api.testAiMcp(s.id));
      setTests((x) => ({ ...x, [s.id]: r }));
    } catch (e) {
      toastError(e);
      setTests((x) => {
        const { [s.id]: _, ...rest } = x;
        return rest;
      });
    }
  };
  const signIn = (s: { id: string }) => mcpSignIn(() => (admin ? api.startAdminAiMcpOAuth(s.id) : api.startAiMcpOAuth(s.id)), () => {
    refresh();
    void test(s);
  });
  const signOut = async (s: { id: string }) => {
    try {
      await (admin ? api.signOutAdminAiMcp(s.id) : api.signOutAiMcp(s.id));
      refresh();
      setTests((x) => ({ ...x, [s.id]: undefined as never }));
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (s: AiMcpServerDTO) => {
    if (!(await confirm({ title: t('„{name}“ löschen?', { name: s.name }), message: t('Der Server und seine Anmeldungen werden gelöscht.'), okLabel: t('Löschen'), danger: true }))) return;
    try {
      await (admin ? api.deleteAdminAiMcp(s.id) : api.deleteAiMcp(s.id));
      refresh();
    } catch (e) {
      toastError(e);
    }
  };
  const importJson = async () => {
    const json = await prompt({
      title: t('Server aus JSON einfügen'),
      label: t('JSON'),
      multiline: true,
      placeholder: '{ "mcpServers": { "dateien": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data"] } } }',
      okLabel: t('Einfügen'),
      hint: t('Das Format von Claude Desktop, Cursor und anderen („mcpServers“).'),
    });
    if (!json?.trim()) return;
    try {
      const made = await api.importAdminAiMcp(json);
      toast(t('{n} Server eingefügt', { n: made.length }), 'success');
      refresh();
    } catch (e) {
      toastError(e);
    }
  };
  const showLog = async (s: AiMcpServerDTO) => {
    try {
      setLog({ name: s.name, lines: await api.adminAiMcpLog(s.id) });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <>
      <SettingsHeading>{admin ? t('MCP-Server') : t('Werkzeuge (MCP)')}</SettingsHeading>
      <p className="setting-desc">
        {admin
          ? t('Server nach dem Model Context Protocol geben der KI Werkzeuge, Prompts und Ressourcen. Werkzeuge, die etwas verändern, erlauben die Benutzer im Chat.')
          : t('MCP-Server geben der KI Werkzeuge. Im Eingabefeld schaltest du sie unter „Werkzeuge“ je Frage an und aus.')}
      </p>
      {!admin &&
        available.map((s) => (
          <div key={s.id} className="ai-mcp-card card">
            <div className="ai-mcp-card-main">
              {s.needsSignIn && !s.signedIn ? <Lock size={15} /> : <Plug size={15} />}
              <strong>{s.name}</strong>
              {s.needsSignIn && <span className={`badge ${s.signedIn ? 'badge-ok' : ''}`}>{s.signedIn ? t('Angemeldet') : t('Anmeldung nötig')}</span>}
              <div className="spacer" />
              {(!s.needsSignIn || s.signedIn) && (
                <button className="btn small" onClick={() => setToolsOf({ server: s, mode: 'user' })}>
                  <Wrench size={13} /> {t('Werkzeuge')}
                </button>
              )}
              {s.needsSignIn &&
                (s.signedIn ? (
                  <button className="btn small" onClick={() => void signOut(s)}>
                    <LogOut size={13} /> {t('Abmelden')}
                  </button>
                ) : (
                  <button className="btn small primary" onClick={() => void signIn(s)}>
                    <LogIn size={13} /> {t('Anmelden')}
                  </button>
                ))}
            </div>
          </div>
        ))}
      {!admin && canAdd && <SettingsHeading>{t('Eigene MCP-Server')}</SettingsHeading>}
      {(admin || canAdd) && (
        <div className="ai-skills-actions">
          <button className="btn" onClick={() => setEditing('new')}>
            <Plus size={14} /> {admin ? t('Server hinzufügen') : t('Eigenen Server hinzufügen')}
          </button>
          {admin && (
            <button className="btn" onClick={() => void importJson()}>
              <ClipboardPaste size={14} /> {t('Aus JSON einfügen …')}
            </button>
          )}
        </div>
      )}
      <div ref={held.ref} style={held.style}>
      {servers === null &&
        (loadError ? (
          <EmptyState
            compact
            title={t('Die MCP-Server konnten nicht geladen werden.')}
            action={
              <button className="btn small" onClick={() => void load()}>
                {t('Erneut versuchen')}
              </button>
            }
          />
        ) : (
          <Skeleton variant="rows" count={2} height={48} />
        ))}
      {servers?.length === 0 && (admin || canAdd) && (
        <EmptyState compact icon={<Plug size={20} />} title={t('Noch keine Server.')} hint={admin ? t('Mit „Server hinzufügen“ oder „Aus JSON einfügen …“ kommt der erste dazu.') : undefined} />
      )}
      {servers?.map((s) => {
        const r = tests[s.id];
        const oauth = s.auth === 'oauth' || s.auth === 'oauth_user';
        return (
          <div key={s.id} className={`ai-mcp-card card ${s.enabled ? '' : 'is-disabled'}`} data-mcp={s.name}>
            <div className="ai-mcp-card-main">
              <Plug size={15} />
              <strong>{s.name}</strong>
              <span className="badge">{s.transport === 'stdio' ? 'stdio' : s.transport.toUpperCase()}</span>
              {s.auth !== 'none' && <span className="badge">{t(AUTHS.find((a) => a[0] === s.auth)![1])}</span>}
              {s.access === 'restricted' && <span className="badge">{t('eingeschränkt')}</span>}
              {!s.enabled && <span className="badge">{t('deaktiviert')}</span>}
              {!s.defaultOn && <span className="badge">{t('standardmäßig aus')}</span>}
              <div className="spacer" />
              <button className="btn small" disabled={r === 'busy'} onClick={() => void test(s)}>
                <Play size={13} /> {t('Testen')}
              </button>
              <button className="btn small" onClick={() => setToolsOf({ server: s, mode: admin ? 'admin' : 'own' })}>
                <Wrench size={13} /> {t('Werkzeuge')}
              </button>
              <button
                className="icon-btn"
                aria-label={t('Mehr zu „{name}“', { name: s.name })}
                onClick={(e) =>
                  openMenu(e, [
                    { label: t('Bearbeiten'), icon: <Pencil size={14} />, onClick: () => setEditing(s) },
                    oauth && { label: t('Anmelden'), icon: <LogIn size={14} />, onClick: () => void signIn(s) },
                    oauth && { label: t('Abmelden'), icon: <LogOut size={14} />, onClick: () => void signOut(s) },
                    admin && s.transport === 'stdio' && { label: t('Protokoll'), icon: <ScrollText size={14} />, onClick: () => void showLog(s) },
                    'separator',
                    { label: t('Löschen'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(s) },
                  ])
                }
              >
                <MoreHorizontal size={15} />
              </button>
            </div>
            <div className="faint ai-connection-url">{s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}</div>
            {r === 'busy' && <p className="hint">{t('Verbinde …')}</p>}
            {r && r !== 'busy' && (
              <div className={`ai-mcp-test ${r.ok ? 'is-ok' : 'is-error'}`}>
                {r.ok ? (
                  <>
                    <div className="ai-mcp-test-head">
                      {t('Verbunden')}
                      {r.server && ` · ${r.server.name} ${r.server.version}`} ·{' '}
                      {r.tools.length > 0 ? (
                        <button className="link-btn" onClick={() => setToolsOf({ server: s, mode: admin ? 'admin' : 'own' })}>
                          {t('{n} Werkzeuge', { n: r.tools.length })}
                        </button>
                      ) : (
                        t('{n} Werkzeuge', { n: r.tools.length })
                      )}{' '}
                      · {t('{n} Prompts', { n: r.prompts.length })} · {t('{n} Ressourcen', { n: r.resources.length })}
                    </div>
                    {r.tools.length > 0 && <div className="faint ai-mcp-test-rules">{ruleSummary(r.tools)}</div>}
                  </>
                ) : (
                  <div className="ai-mcp-test-head">
                    {r.needsLogin ? t('Anmeldung nötig') : t('Fehler: {message}', { message: r.error ?? '?' })}
                    {r.needsLogin && (
                      <button className="btn small primary" onClick={() => void signIn(s)}>
                        <LogIn size={13} /> {t('Anmelden')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      </div>
      {toolsOf && (
        <McpToolsDialog
          server={toolsOf.server}
          mode={toolsOf.mode}
          policy={'policy' in toolsOf.server ? toolsOf.server.policy : {}}
          onClose={() => setToolsOf(null)}
          onSaved={(policy) => {
            const id = toolsOf.server.id;
            setServers((l) => (l ?? []).map((x) => (x.id === id ? { ...x, policy } : x)));
            // An open test result shows the old rules: test again when it is shown.
            setTests((x) => {
              const { [id]: _drop, ...rest } = x;
              return rest;
            });
          }}
        />
      )}
      {log && (
        <Modal
          title={t('Protokoll von „{name}“', { name: log.name })}
          onClose={() => setLog(null)}
          wide
          footer={
            <>
              <div className="spacer" />
              <button className="btn primary" onClick={() => setLog(null)}>
                {t('Fertig')}
              </button>
            </>
          }
        >
          <div className="modal-body">
            <div className="faint">{t('Ausgabe (stderr)')}</div>
            <pre className="ai-mcp-log">{log.lines.join('\n') || t('(noch keine Ausgabe)')}</pre>
          </div>
        </Modal>
      )}
      {editing && (
        <McpServerDialog
          server={editing === 'new' ? null : editing}
          admin={admin}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            setEditing(null);
            refresh();
            void test(s);
          }}
        />
      )}
    </>
  );
}

/** Lines "KEY=value" to an object (empty lines and comments ignored). */
function pairs(text: string, sep: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const i = l.indexOf(sep);
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

function McpServerDialog({ server, admin, onClose, onSaved }: { server: AiMcpServerDTO | null; admin: boolean; onClose: () => void; onSaved: (s: AiMcpServerDTO) => void }) {
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<AiMcpTransport>(server?.transport ?? 'http');
  const [url, setUrl] = useState(server?.url ?? '');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState((server?.args ?? []).join('\n'));
  const [env, setEnv] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string | null>(null);
  const [auth, setAuth] = useState<AiMcpAuth>(server?.auth ?? 'none');
  const [bearer, setBearer] = useState<string | null>(null);
  const [clientId, setClientId] = useState(server?.oauth.clientId ?? '');
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [scopes, setScopes] = useState(server?.oauth.scopes ?? '');
  const [defaultOn, setDefaultOn] = useState(server?.defaultOn ?? true);
  const [enabled, setEnabled] = useState(server?.enabled ?? true);
  const [timeoutSec, setTimeoutSec] = useState(server?.timeoutSec ?? 60);
  const [access, setAccess] = useState({ access: server?.access ?? ('all' as const), users: server?.users ?? [], groups: server?.groups ?? [] });
  const [busy, setBusy] = useState(false);
  // W-6: anything typed asks before the dialog closes without saving.
  const snapshot = JSON.stringify([name, transport, url, command, args, env ?? '', headers ?? '', auth, bearer ?? '', clientId, clientSecret ?? '', scopes, defaultOn, enabled, timeoutSec, access]);
  const initial = useMemo(() => snapshot, []);
  const dirty = snapshot !== initial;
  const transports = admin ? TRANSPORTS : TRANSPORTS.filter(([v]) => v !== 'stdio');
  const auths = admin ? AUTHS : AUTHS.filter(([v]) => v !== 'oauth_user');
  const save = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    const input: Partial<AiMcpServerInput> & Pick<AiMcpServerInput, 'name' | 'transport'> = {
      name: name.trim(),
      transport,
      ...(transport === 'stdio' ? { command: command.trim(), args: args.split('\n').map((a) => a.trim()).filter(Boolean) } : { url: url.trim() }),
      ...(env !== null ? { env: pairs(env, '=') } : {}),
      ...(headers !== null ? { headers: pairs(headers, ':') } : {}),
      auth,
      ...(bearer !== null ? { bearer } : {}),
      oauthClientId: clientId.trim(),
      oauthScopes: scopes.trim(),
      ...(clientSecret !== null ? { oauthClientSecret: clientSecret } : {}),
      defaultOn,
      enabled,
      timeoutSec,
      ...(admin ? access : {}),
    };
    try {
      const s = server ? await (admin ? api.updateAdminAiMcp(server.id, input) : api.updateAiMcp(server.id, input)) : await (admin ? api.createAdminAiMcp(input) : api.createAiMcp(input));
      onSaved(s);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const valid = !!name.trim() && (transport === 'stdio' ? !!command.trim() : /^https?:\/\/\S+$/.test(url.trim()));
  return (
    <Modal
      title={server ? t('MCP-Server bearbeiten') : t('MCP-Server hinzufügen')}
      size="lg"
      onClose={onClose}
      dirty={dirty && !busy}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" form="mcp-server-form" type="submit" disabled={busy || !valid}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="mcp-server-form" className="modal-body" onSubmit={save}>
        <div className="field">
          <label htmlFor="mcp-name">{t('Name')}</label>
          <input id="mcp-name" className="input" maxLength={80} value={name} placeholder="GitHub" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="mcp-transport">{t('Verbindung')}</label>
          <select id="mcp-transport" className="input" value={transport} onChange={(e) => setTransport(e.target.value as AiMcpTransport)}>
            {transports.map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </div>
        {transport === 'stdio' ? (
          <>
            <div className="field">
              <label htmlFor="mcp-command">{t('Befehl')}</label>
              <input id="mcp-command" className="input mono" value={command} placeholder="npx" onChange={(e) => setCommand(e.target.value)} />
              <span className="hint">{t('Läuft im Server-Container (ohne Shell), Arbeitsordner unter /data/mcp/<id>. npx ist vorhanden.')}</span>
            </div>
            <div className="field">
              <label htmlFor="mcp-args">{t('Argumente (eins pro Zeile)')}</label>
              <textarea id="mcp-args" className="input mono" rows={3} value={args} placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/data/vaults'} onChange={(e) => setArgs(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="mcp-env">{t('Umgebungsvariablen (NAME=Wert je Zeile)')}</label>
              <textarea
                id="mcp-env"
                className="input mono"
                rows={2}
                value={env ?? ''}
                placeholder={server?.envKeys.length ? t('Gesetzt: {keys} – leer lassen = unverändert, sonst alle neu eintragen', { keys: server.envKeys.join(', ') }) : 'API_KEY=…'}
                onChange={(e) => setEnv(e.target.value)}
              />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label htmlFor="mcp-url">{t('Adresse')}</label>
              <input id="mcp-url" className="input mono" value={url} placeholder="https://mcp.example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
              {!admin && <span className="hint">{t('Nur öffentliche Adressen (keine im lokalen Netz).')}</span>}
            </div>
            <div className="field">
              <label htmlFor="mcp-headers">{t('Zusätzliche Header (Name: Wert je Zeile)')}</label>
              <textarea
                id="mcp-headers"
                className="input mono"
                rows={2}
                value={headers ?? ''}
                placeholder={server?.headerKeys.length ? t('Gesetzt: {keys} – leer lassen = unverändert, sonst alle neu eintragen', { keys: server.headerKeys.join(', ') }) : 'X-Api-Key: …'}
                onChange={(e) => setHeaders(e.target.value)}
              />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="mcp-auth">{t('Anmeldung')}</label>
          <select id="mcp-auth" className="input" value={auth} onChange={(e) => setAuth(e.target.value as AiMcpAuth)}>
            {auths.map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </div>
        {auth === 'bearer' && (
          <div className="field">
            <label htmlFor="mcp-bearer">{t('Token')}</label>
            <input id="mcp-bearer" className="input mono" type="password" autoComplete="off" value={bearer ?? ''} placeholder={server?.hasBearer ? t('gesetzt – leer lassen = unverändert') : ''} onChange={(e) => setBearer(e.target.value)} />
          </div>
        )}
        {(auth === 'oauth' || auth === 'oauth_user') && (
          <>
            <p className="hint">{t('Nach dem Speichern „Anmelden“. Der Server findet die Anmeldeseite selbst und registriert sich, wenn der Anbieter das erlaubt; sonst Client-ID (und Secret) des Anbieters eintragen.')}</p>
            <div className="field">
              <label htmlFor="mcp-client">{t('Client-ID (optional)')}</label>
              <input id="mcp-client" className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="mcp-secret">{t('Client-Secret (optional)')}</label>
              <input id="mcp-secret" className="input mono" type="password" autoComplete="off" value={clientSecret ?? ''} placeholder={server?.oauth.hasSecret ? t('gesetzt – leer lassen = unverändert') : ''} onChange={(e) => setClientSecret(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="mcp-scopes">{t('Scopes (optional)')}</label>
              <input id="mcp-scopes" className="input mono" value={scopes} onChange={(e) => setScopes(e.target.value)} />
            </div>
          </>
        )}
        <ToggleSetting name={t('Standardmäßig an')} desc={t('Neue Fragen nutzen den Server, bis man ihn unter „Werkzeuge“ abschaltet.')} checked={defaultOn} onChange={setDefaultOn} />
        <ToggleSetting name={t('Aktiv')} checked={enabled} onChange={setEnabled} />
        {/* W-5: clamped when the field is left, not on every key stroke. */}
        <NumberSetting name={t('Zeitlimit pro Aufruf')} value={timeoutSec} min={5} max={600} unit={t('Sekunden')} onChange={setTimeoutSec} />
        {admin && <AccessFields what={t('den Server')} access={access.access} users={access.users} groups={access.groups} onChange={(p) => setAccess((a) => ({ ...a, ...p }))} />}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
