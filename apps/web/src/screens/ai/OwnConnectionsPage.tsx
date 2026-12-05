import { useEffect, useState } from 'react';
import {
  AI_DEFAULT_URLS,
  AI_PROVIDER_LABELS,
  ANTIGRAVITY_USAGE_URL,
  CHATGPT_REDIRECT_URI,
  CHATGPT_USAGE_URL,
  CLAUDE_USAGE_URL,
  USER_CONNECTION_TYPES,
  isCliPlan,
  isPlanConnection,
  locale,
  t,
  type AiClientConfig,
  type AiConnectionDTO,
  type AiModelDTO,
  type AiModelPatch,
  type AiOwnUsageStats,
  type AiParams,
  type ClaudeCodeStatus,
  type UserConnectionType,
} from '@vault/shared';
import { Brain, Cable, ExternalLink, Eye, Image as ImageIcon, LogIn, LogOut, Pencil, PlugZap, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { api } from '../../lib/connection';
import { refreshInfo } from '../../lib/ai';
import { toast, toastError, useApp } from '../../lib/store';
import { openExternal } from '../../lib/util';
import { confirm, EmptyState, LoadFailed, Modal, prompt } from '../../components/ui';
import { Segmented, SettingsHeading, SettingsPageSkeleton, TextSetting, Toggle, ToggleSetting } from '../../components/settings-ui';
import { ConnectionQuotaView } from '../AdminAiStats';
import { ParamsEditor, PromptField } from './fields';
import { useAi } from './store';

const PROVIDER_BADGES: Record<UserConnectionType, string> = {
  'claude-code': 'Claude-Abo',
  antigravity: 'Gemini-Abo',
  chatgpt: 'ChatGPT',
  anthropic: 'Anthropic',
  google: 'Gemini',
  openai: 'OpenAI',
};

const USAGE_RANGES: [number, string][] = [
  [7, '7 Tage'],
  [30, '30 Tage'],
  [90, '90 Tage'],
  [0, 'Gesamt'],
];

const num = (n: number) => n.toLocaleString(locale());
const compact = (n: number) => (n < 10_000 ? num(n) : new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const formatDateTime = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Einstellungen → Ask AI → Verbindungen & Kontingent:
 * Personal AI connections & subscriptions (capability `ai.connections`) and personal usage statistics.
 */
export function OwnConnectionsPage({ config }: { config: AiClientConfig | null }) {
  const [connections, setConnections] = useState<AiConnectionDTO[] | null>(null);
  const [models, setModels] = useState<AiModelDTO[]>([]);
  const [cliStatus, setCliStatus] = useState<{ claudeCode: ClaudeCodeStatus; antigravity: ClaudeCodeStatus } | null>(null);
  const [usage, setUsage] = useState<AiOwnUsageStats | null>(null);
  const [days, setDays] = useState(7);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<AiConnectionDTO | 'new' | null>(null);
  const [signIn, setSignIn] = useState<AiConnectionDTO | null>(null);
  const [modelDialog, setModelDialog] = useState<AiModelDTO | null>(null);

  const refreshConfig = () => {
    void refreshInfo();
    return api
      .aiConfig()
      .then((next) => useAi.setState({ config: next }))
      .catch(() => undefined);
  };

  const load = async () => {
    try {
      const [data, stats] = await Promise.all([api.aiOwnConnections(), api.aiOwnUsage(days)]);
      setConnections(data.connections);
      setModels(data.models);
      setCliStatus(data.cliStatus);
      setUsage(stats);
      setFailed(false);
    } catch (e) {
      toastError(e);
      setFailed(true);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    api
      .aiOwnUsage(days)
      .then(setUsage)
      .catch(() => undefined);
  }, [days]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const patchModel = async (id: string, patch: Omit<AiModelPatch, 'isDefault' | 'access' | 'users' | 'groups' | 'sort'>): Promise<boolean> => {
    try {
      const updated = await api.aiOwnUpdateModel(id, patch);
      setModels((list) => list.map((m) => (m.id === id ? updated : m)));
      if (modelDialog?.id === id) setModelDialog(updated);
      void refreshConfig();
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };

  if (!connections) {
    return failed ? <LoadFailed onRetry={() => void load()} /> : <SettingsPageSkeleton groups={[2, 4]} />;
  }

  const fallbackParams: AiParams = { temperature: null, topP: null, maxTokens: null, contextLength: null };
  const chatgptUsageUrl = config?.chatgptUsageUrl ?? CHATGPT_USAGE_URL;

  return (
    <div className="own-ai-connections">
      <SettingsHeading>{t('Mein Verbrauch')}</SettingsHeading>
      <div className="ai-stats-head">
        <p className="hint" style={{ margin: 0 }}>
          {t('Alle Anfragen über deine persönlichen und gemeinsamen Modelle. Inhalte werden nicht gespeichert.')}
        </p>
        <Segmented label={t('Zeitraum')} value={days} options={USAGE_RANGES.map(([d, label]) => ({ value: d, label: t(label) }))} onChange={setDays} />
      </div>
      {usage && (
        <>
          <div className="stat-tiles">
            <div className="stat-tile">
              <div className="stat-tile-label">{t('Heute')}</div>
              <div className="stat-tile-value">{num(usage.today.requests)}</div>
              <div className="stat-tile-sub">{t('{n} Tokens', { n: compact(usage.today.tokens) })}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">{t('7 Tage')}</div>
              <div className="stat-tile-value">{num(usage.week.requests)}</div>
              <div className="stat-tile-sub">{t('{n} Tokens', { n: compact(usage.week.tokens) })}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">{t('30 Tage')}</div>
              <div className="stat-tile-value">{num(usage.month.requests)}</div>
              <div className="stat-tile-sub">{t('{n} Tokens', { n: compact(usage.month.tokens) })}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-tile-label">{t('Zeitraum')}</div>
              <div className="stat-tile-value">{num(usage.totals.requests)}</div>
              <div className="stat-tile-sub">
                {t('{in} ein · {out} aus', { in: compact(usage.totals.tokensIn), out: compact(usage.totals.tokensOut) })}
              </div>
            </div>
          </div>
          {usage.byModel.length > 0 && (
            <div className="table-scroll">
              <table className="table ai-stats-table">
                <thead>
                  <tr>
                    <th>{t('Modell')}</th>
                    <th className="num">{t('Anfragen')}</th>
                    <th className="num hide-mobile">{t('Tokens ein')}</th>
                    <th className="num hide-mobile">{t('Tokens aus')}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.byModel.slice(0, 10).map((r) => (
                    <tr key={r.key}>
                      <td>
                        {r.label}
                        {r.sub && <span className="faint"> · {r.sub}</span>}
                      </td>
                      <td className="num">{num(r.requests)}</td>
                      <td className="num hide-mobile">{compact(r.tokensIn)}</td>
                      <td className="num hide-mobile">{compact(r.tokensOut)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <SettingsHeading>{t('Eigene KI-Verbindungen')}</SettingsHeading>
      <p className="setting-desc">
        {t('Eigene Abos (ChatGPT, Claude, Gemini) und API-Schlüssel stehen nur dir zur Verfügung. Höchstens 10 Verbindungen.')}
      </p>
      {connections.length === 0 ? (
        <EmptyState
          compact
          icon={<Cable size={22} />}
          title={t('Noch keine eigene Verbindung')}
          hint={t('Verbinde dein eigenes ChatGPT-, Claude- oder Gemini-Abo oder hinterlege einen eigenen API-Schlüssel.')}
        />
      ) : (
        <div className="ai-connections">
          {connections.map((c) => {
            const cliMissing =
              (c.type === 'claude-code' && cliStatus && !cliStatus.claudeCode.installed) ||
              (c.type === 'antigravity' && cliStatus && !cliStatus.antigravity.installed);
            const usageUrl = c.type === 'claude-code' ? CLAUDE_USAGE_URL : c.type === 'antigravity' ? ANTIGRAVITY_USAGE_URL : chatgptUsageUrl;
            return (
              <div key={c.id} className={`ai-connection card ${c.enabled ? '' : 'is-disabled'}`} data-connection={c.name}>
                <div className="ai-connection-main">
                  <strong>{c.name}</strong>
                  <span className="badge">{t(PROVIDER_BADGES[c.type as UserConnectionType] ?? c.type)}</span>
                  <span className="badge">{t('Persönlich')}</span>
                  {!c.enabled && <span className="badge">{t('deaktiviert')}</span>}
                  {c.oauth && (
                    <>
                      {c.oauth.status === 'connected' ? (
                        <span className="badge badge-ok">{t('Verbunden')}</span>
                      ) : c.oauth.status === 'reauth' ? (
                        <span className="badge badge-warn">{t('Neu anmelden nötig')}</span>
                      ) : (
                        <span className="badge">{t('Nicht angemeldet')}</span>
                      )}
                      {c.oauth.limitHitAt && (
                        <span className="badge badge-warn">{t('Limit erreicht seit {time}', { time: formatDateTime(c.oauth.limitHitAt) })}</span>
                      )}
                    </>
                  )}
                  <div className="faint ai-connection-url">
                    {c.oauth ? (
                      <>
                        {c.oauth.status === 'connected'
                          ? t('Angemeldet als {email}', { email: c.oauth.email || '–' })
                          : c.oauth.status === 'reauth' && c.oauth.email
                            ? t('Anmeldung für {email} abgelaufen – bitte neu anmelden', { email: c.oauth.email })
                            : t('Nicht angemeldet')}{' '}
                        · {t('{n} Modelle', { n: c.modelCount })} ·{' '}
                        <a href={usageUrl} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(usageUrl))}>
                          {t('Nutzung ansehen')} <ExternalLink size={11} />
                        </a>
                      </>
                    ) : (
                      <>
                        {c.baseUrl}
                        {c.hasKey && <> · {t('Schlüssel {hint}', { hint: c.keyHint })}</>} · {t('{n} Modelle', { n: c.modelCount })}
                      </>
                    )}
                  </div>
                  {cliMissing && (
                    <div className="hint ai-test-warning">
                      {c.type === 'antigravity'
                        ? t('Die Antigravity CLI ist auf diesem Server nicht installiert. Ein Administrator muss sie zuerst unter Administration → KI installieren.')
                        : t('Claude Code ist auf diesem Server nicht installiert. Ein Administrator muss es zuerst unter Administration → KI installieren.')}
                    </div>
                  )}
                </div>
                <div className="row" style={{ gap: 4 }}>
                  {c.oauth && c.oauth.status !== 'connected' && (
                    <button className="btn small primary" disabled={busy !== null || !!cliMissing} onClick={() => setSignIn(c)}>
                      <LogIn size={14} /> {t('Anmelden')}
                    </button>
                  )}
                  {c.oauth?.status === 'connected' && (
                    <button
                      className="icon-btn"
                      title={t('Abmelden')}
                      aria-label={t('{name} abmelden', { name: c.name })}
                      onClick={async () => {
                        if (!(await confirm({ title: t('Abmelden?'), message: t('„{name}“ kann danach nicht mehr antworten, bis du dich neu anmeldest.', { name: c.name }), okLabel: t('Abmelden') }))) return;
                        await run(`out-${c.id}`, async () => {
                          await (isCliPlan(c.type) ? api.aiOwnCliLoginLogout(c.id) : api.aiOwnOauthLogout(c.id));
                          await load();
                        });
                      }}
                    >
                      <LogOut size={15} />
                    </button>
                  )}
                  {c.type === 'chatgpt' && (c.oauth?.status === 'connected' || c.oauth?.status === 'reauth') && (
                    <button
                      className="btn small"
                      disabled={busy !== null}
                      onClick={async () => {
                        if (!(await confirm({ title: t('ChatGPT-Konto wechseln?'), message: t('Die bestehende Anmeldung wird zurückgesetzt, sodass du dich mit einem anderen Konto anmelden kannst.'), okLabel: t('Zurücksetzen') }))) return;
                        await run(`reset-${c.id}`, async () => {
                          const next = await api.aiOwnOauthLogout(c.id, { resetClient: true });
                          await load();
                          setSignIn(next);
                        });
                      }}
                    >
                      {t('Anderes Konto')}
                    </button>
                  )}
                  {isCliPlan(c.type) && (
                    <button
                      className="btn small"
                      disabled={busy !== null}
                      onClick={async () => {
                        const id = await prompt({ title: t('Modell hinzufügen'), label: t('Modell-ID'), okLabel: t('Hinzufügen') });
                        if (!id?.trim()) return;
                        await run(`add-${c.id}`, async () => {
                          const m = await api.aiOwnAddModel(c.id, { modelId: id.trim() });
                          toast(t('„{name}“ hinzugefügt', { name: m.modelId }), 'success');
                          await load();
                          void refreshConfig();
                        });
                      }}
                    >
                      <Plus size={14} /> {t('Modell hinzufügen')}
                    </button>
                  )}
                  <button
                    className="btn small"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`test-${c.id}`, async () => {
                        const r = await api.aiOwnTestConnection(c.id);
                        toast(t('Verbindung funktioniert: {n} Modelle gefunden', { n: r.count }), 'success');
                      })
                    }
                  >
                    <PlugZap size={14} /> {t('Testen')}
                  </button>
                  <button
                    className="btn small"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`sync-${c.id}`, async () => {
                        const r = await api.aiOwnSyncConnection(c.id);
                        toast(r.added ? t('{n} neue Modelle – aktiviere sie unten', { n: r.added }) : t('Keine neuen Modelle'), r.added ? 'success' : 'info');
                        await load();
                        void refreshConfig();
                      })
                    }
                  >
                    <RefreshCw size={14} className={busy === `sync-${c.id}` ? 'spin' : ''} /> {t('Modelle abrufen')}
                  </button>
                  <button className="icon-btn" title={t('Bearbeiten')} aria-label={t('{name} bearbeiten', { name: c.name })} onClick={() => setEditing(c)}>
                    <Pencil size={15} />
                  </button>
                  <button
                    className="icon-btn"
                    title={t('Löschen')}
                    aria-label={t('{name} löschen', { name: c.name })}
                    onClick={async () => {
                      if (!(await confirm({ title: t('Verbindung löschen?'), message: t('„{name}“ und ihre Modelle werden entfernt.', { name: c.name }), okLabel: t('Löschen'), danger: true }))) return;
                      await run(`del-${c.id}`, async () => {
                        await api.aiOwnDeleteConnection(c.id);
                        await load();
                        void refreshConfig();
                      });
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                <ConnectionQuotaView
                  connection={c}
                  auto
                  onRefreshCliUsage={(id) => api.aiOwnCliUsage(id)}
                  onChange={(next) => setConnections((list) => (list ? list.map((x) => (x.id === next.id ? next : x)) : list))}
                />
              </div>
            );
          })}
        </div>
      )}
      <button className="btn small" disabled={connections.length >= 10} onClick={() => setEditing('new')}>
        <Plus size={14} /> {t('Verbindung hinzufügen')}
      </button>

      <SettingsHeading>{t('Eigene Modelle')}</SettingsHeading>
      {models.length === 0 ? (
        <EmptyState compact icon={<Brain size={20} />} title={t('Noch keine eigenen Modelle')} hint={t('Mit „Modelle abrufen“ holst du die Modelle deiner Verbindung. Neue Modelle sind zunächst deaktiviert.')} />
      ) : (
        <div className="table-scroll">
          <table className="table ai-models">
            <thead>
              <tr>
                <th>{t('Aktiv')}</th>
                <th>{t('Modell')}</th>
                <th className="hide-mobile">{t('Verbindung')}</th>
                <th title={t('Kann Bilder sehen')}>
                  <Eye size={14} aria-label={t('Kann Bilder sehen')} />
                </th>
                <th title={t('Kann vor der Antwort nachdenken')}>
                  <Brain size={14} aria-label={t('Denkt nach')} />
                </th>
                <th />
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id} data-model={m.modelId}>
                  <td>
                    <Toggle label={t('{name} aktivieren', { name: m.displayName || m.modelId })} checked={m.enabled} onChange={(enabled) => void patchModel(m.id, { enabled })} />
                  </td>
                  <td>
                    <div>
                      {m.displayName || m.modelId}
                      {m.kind === 'image' && (
                        <span className="badge badge-image">
                          <ImageIcon size={11} /> {t('Bild')}
                        </span>
                      )}
                    </div>
                    {m.displayName && <div className="faint small-text">{m.modelId}</div>}
                  </td>
                  <td className="hide-mobile faint">{m.connectionName}</td>
                  <td>
                    <Toggle label={t('{name} kann Bilder sehen', { name: m.displayName || m.modelId })} checked={m.vision} disabled={m.kind === 'image'} onChange={(vision) => void patchModel(m.id, { vision })} />
                  </td>
                  <td>
                    <Toggle label={t('{name} kann nachdenken', { name: m.displayName || m.modelId })} checked={m.thinking} disabled={m.kind === 'image'} onChange={(thinking) => void patchModel(m.id, { thinking })} />
                  </td>
                  <td>
                    <button className="icon-btn" title={t('Modell einstellen')} aria-label={t('{name} einstellen', { name: m.displayName || m.modelId })} onClick={() => setModelDialog(m)}>
                      <Settings2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <OwnConnectionDialog
          connection={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (c, isNew) => {
            setEditing(null);
            if (c.oauth && c.oauth.status !== 'connected') {
              await load();
              setSignIn(c);
              return;
            }
            if (isNew) {
              try {
                const r = await api.aiOwnSyncConnection(c.id);
                toast(t('Verbindung gespeichert: {n} Modelle gefunden – aktiviere sie unten', { n: r.added }), 'success');
              } catch (e) {
                toastError(e);
              }
            }
            await load();
            void refreshConfig();
          }}
        />
      )}

      {signIn && isCliPlan(signIn.type) && (
        <OwnCliSignInDialog
          connection={signIn}
          onClose={() => setSignIn(null)}
          onDone={async (c) => {
            setSignIn(null);
            try {
              const r = await api.aiOwnSyncConnection(c.id);
              toast(t('Angemeldet: {n} Modelle gefunden – aktiviere sie unten', { n: r.added }), 'success');
            } catch (e) {
              toastError(e);
            }
            await load();
            void refreshConfig();
          }}
        />
      )}

      {signIn && !isCliPlan(signIn.type) && (
        <OwnChatgptSignInDialog
          connection={signIn}
          onClose={() => setSignIn(null)}
          onDone={async (c) => {
            setSignIn(null);
            try {
              const r = await api.aiOwnSyncConnection(c.id);
              toast(t('Bei ChatGPT angemeldet: {n} Modelle gefunden – aktiviere sie unten', { n: r.added }), 'success');
            } catch (e) {
              toastError(e);
            }
            await load();
            void refreshConfig();
          }}
        />
      )}

      {modelDialog && (
        <Modal
          title={modelDialog.displayName || modelDialog.modelId}
          size="lg"
          onClose={() => setModelDialog(null)}
          footer={
            <>
              <button
                className="btn danger solid"
                onClick={async () => {
                  if (!(await confirm({ title: t('Modell entfernen?'), message: t('Es taucht beim nächsten „Modelle abrufen“ deaktiviert wieder auf.'), okLabel: t('Entfernen'), danger: true }))) return;
                  try {
                    await api.aiOwnDeleteModel(modelDialog.id);
                    setModelDialog(null);
                    await load();
                    void refreshConfig();
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                <Trash2 size={14} /> {t('Modell entfernen')}
              </button>
              <div className="spacer" />
              <button className="btn primary" onClick={() => setModelDialog(null)}>
                {t('Fertig')}
              </button>
            </>
          }
        >
          <div className="modal-body">
            <p className="setting-desc">
              {modelDialog.modelId} · {modelDialog.connectionName}
            </p>
            <ToggleSetting name={t('Aktiv')} checked={modelDialog.enabled} onChange={(enabled) => void patchModel(modelDialog.id, { enabled })} />
            <TextSetting name={t('Anzeigename')} value={modelDialog.displayName} placeholder={modelDialog.modelId} onChange={(displayName) => patchModel(modelDialog.id, { displayName })} />
            {modelDialog.kind !== 'image' && (
              <>
                <ToggleSetting name={t('Kann Bilder sehen')} checked={modelDialog.vision} onChange={(vision) => void patchModel(modelDialog.id, { vision })} />
                <ToggleSetting name={t('Kann nachdenken')} checked={modelDialog.thinking} onChange={(thinking) => void patchModel(modelDialog.id, { thinking })} />
                <PromptField name={t('System-Prompt des Modells')} value={modelDialog.systemPrompt} onChange={(systemPrompt) => patchModel(modelDialog.id, { systemPrompt })} />
                <SettingsHeading>{t('Parameter')}</SettingsHeading>
                <ParamsEditor value={modelDialog.params} fallback={fallbackParams} onChange={(params) => patchModel(modelDialog.id, { params })} />
              </>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

function OwnConnectionDialog({
  connection,
  onClose,
  onSaved,
}: {
  connection: AiConnectionDTO | null;
  onClose: () => void;
  onSaved: (c: AiConnectionDTO, isNew: boolean) => void;
}) {
  const me = useApp((s) => s.user);
  const [type, setType] = useState<UserConnectionType>((connection?.type as UserConnectionType) ?? 'chatgpt');
  const [name, setName] = useState(connection?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const plan = isPlanConnection(type);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveUrl = baseUrl.trim() || AI_DEFAULT_URLS[type];
    const effectiveName = name.trim() || t(AI_PROVIDER_LABELS[type]).split(' ')[0];
    setSaving(true);
    try {
      const saved = connection
        ? await api.aiOwnUpdateConnection(connection.id, {
            name: effectiveName,
            baseUrl: effectiveUrl,
            enabled,
            ...(!plan ? (removeKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}) : {}),
          })
        : await api.aiOwnCreateConnection({
            name: effectiveName,
            type,
            baseUrl: effectiveUrl,
            enabled,
            ...(!plan && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          });
      onSaved(saved, !connection);
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={connection ? t('Verbindung bearbeiten') : t('Verbindung hinzufügen')}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="own-ai-connection-form" disabled={saving}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="own-ai-connection-form" className="modal-body" onSubmit={submit}>
        {!connection && (
          <div className="field">
            <label htmlFor="own-aic-type">{t('Anbieter')}</label>
            <select id="own-aic-type" className="input" value={type} onChange={(e) => setType(e.target.value as UserConnectionType)}>
              {USER_CONNECTION_TYPES.map((p) => (
                <option key={p} value={p}>
                  {t(AI_PROVIDER_LABELS[p])}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="own-aic-name">{t('Name')}</label>
          <input id="own-aic-name" className="input" maxLength={80} value={name} placeholder={t(AI_PROVIDER_LABELS[type]).split(' ')[0]} onChange={(e) => setName(e.target.value)} />
        </div>
        {!plan && (
          <>
            <div className="field">
              <label htmlFor="own-aic-url">{t('Basis-URL')}</label>
              <input id="own-aic-url" className="input" type="url" value={baseUrl} placeholder={AI_DEFAULT_URLS[type]} onChange={(e) => setBaseUrl(e.target.value)} />
              {!me?.isAdmin && (
                <p className="hint">{t('Nur öffentliche http(s)-Adressen sind erlaubt (keine lokalen oder privaten IP-Adressen).')}</p>
              )}
            </div>
            <div className="field">
              <label htmlFor="own-aic-key">{t('API-Schlüssel')}</label>
              <input
                id="own-aic-key"
                className="input"
                type="password"
                autoComplete="off"
                value={apiKey}
                disabled={removeKey}
                placeholder={connection?.hasKey ? t('Unverändert ({hint})', { hint: connection.keyHint }) : 'sk-…'}
                onChange={(e) => setApiKey(e.target.value)}
              />
              {connection?.hasKey && <ToggleSetting name={t('Gespeicherten Schlüssel entfernen')} checked={removeKey} onChange={setRemoveKey} />}
              <p className="hint">{t('Wird verschlüsselt gespeichert und nie an Browser oder Apps übertragen.')}</p>
            </div>
          </>
        )}
        <ToggleSetting name={t('Verbindung aktiv')} checked={enabled} onChange={setEnabled} />
      </form>
    </Modal>
  );
}

function OwnChatgptSignInDialog({ connection, onClose, onDone }: { connection: AiConnectionDTO; onClose: () => void; onDone: (c: AiConnectionDTO) => void }) {
  const [started, setStarted] = useState(false);
  const [callback, setCallback] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async () => {
    try {
      const { url } = await api.aiOwnOauthStart(connection.id);
      openExternal(url);
      setStarted(true);
    } catch (e) {
      toastError(e);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!callback.trim()) return;
    setBusy(true);
    try {
      onDone(await api.aiOwnOauthComplete(connection.id, callback.trim()));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('Bei ChatGPT anmelden')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="own-chatgpt-signin-form" disabled={busy || !callback.trim()}>
            {t('Verbinden')}
          </button>
        </>
      }
    >
      <form id="own-chatgpt-signin-form" className="modal-body chatgpt-signin" onSubmit={submit}>
        <ol className="signin-steps">
          <li>
            <p>{t('Melde dich mit deinem ChatGPT-Konto an und bestätige die Freigabe für „{name}“.', { name: connection.name })}</p>
            <button type="button" className={`btn ${started ? '' : 'primary'}`} onClick={() => void start()}>
              <ExternalLink size={14} /> {started ? t('Anmeldeseite erneut öffnen') : t('Anmeldeseite öffnen')}
            </button>
          </li>
          <li>
            <p>
              {t('Danach landet der Browser auf einer Seite, die nicht lädt ({address} …). Kopiere die vollständige Adresse aus der Adresszeile und füge sie hier ein.', {
                address: CHATGPT_REDIRECT_URI,
              })}
            </p>
            <textarea
              className="input"
              rows={3}
              spellCheck={false}
              placeholder={`${CHATGPT_REDIRECT_URI}?code=…&state=…`}
              value={callback}
              onChange={(e) => setCallback(e.target.value)}
            />
          </li>
        </ol>
      </form>
    </Modal>
  );
}

function OwnCliSignInDialog({ connection, onClose, onDone }: { connection: AiConnectionDTO; onClose: () => void; onDone: (c: AiConnectionDTO) => void }) {
  const agy = connection.type === 'antigravity';
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setStarting(true);
    try {
      const { url } = await api.aiOwnCliLoginStart(connection.id);
      openExternal(url);
      setStarted(true);
    } catch (e) {
      toastError(e);
    } finally {
      setStarting(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    try {
      onDone(await api.aiOwnCliLoginComplete(connection.id, code.trim()));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={agy ? t('Bei Google anmelden') : t('Bei Claude anmelden')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="own-cli-signin-form" disabled={busy || !code.trim()}>
            {t('Verbinden')}
          </button>
        </>
      }
    >
      <form id="own-cli-signin-form" className="modal-body chatgpt-signin" onSubmit={submit}>
        <ol className="signin-steps">
          <li>
            <p>{agy ? t('Melde dich bei Google an und kopiere den angezeigten Anmeldecode.') : t('Melde dich bei Claude an und kopiere den angezeigten Anmeldecode.')}</p>
            <button type="button" className={`btn ${started ? '' : 'primary'}`} disabled={starting} onClick={() => void start()}>
              <ExternalLink size={14} /> {started ? t('Anmeldeseite erneut öffnen') : t('Anmeldeseite öffnen')}
            </button>
          </li>
          <li>
            <p>{t('Füge den Code hier ein:')}</p>
            <textarea className="input" rows={3} spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
          </li>
        </ol>
      </form>
    </Modal>
  );
}
