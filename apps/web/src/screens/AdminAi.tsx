import { useEffect, useRef, useState } from 'react';
import { AudioLines, BarChart3, Brain, CalendarClock, Cable, Download, ExternalLink, Eye, Globe, Image as ImageIcon, LogIn, LogOut, PenLine, Pencil, PlugZap, Plus, RefreshCw, Search, Settings2, SlidersHorizontal, Sparkles, Star, Trash2, Workflow, Wrench } from 'lucide-react';
import {
  AI_SEARCH_STEPS_MAX,
  AI_SEARCHES_PER_STEP_MAX,
  AI_DEFAULT_URLS,
  AI_PROVIDER_LABELS,
  AI_PROVIDER_TYPES,
  CHATGPT_REDIRECT_URI,
  CHATGPT_USAGE_URL,
  ANTIGRAVITY_SIZE_MB,
  ANTIGRAVITY_USAGE_URL,
  CLAUDE_CODE_SIZE_MB,
  isCliPlan,
  isPlanConnection,
  CLAUDE_USAGE_URL,
  FAL_SUGGESTIONS,
  isImageOnlyType,
  REPLICATE_SUGGESTIONS,
  locale,
  t,
  type AiConnectionDTO,
  type AiModelDTO,
  type AiModelPatch,
  type AiParams,
  type AiProviderType,
  type AiRoutingProfile,
  type AiServerSettings,
  type AiTaskModelStatus,
  type ClaudeCodeStatus,
  type UserSummary,
} from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError, useApp } from '../lib/store';
import { confirm, EmptyState, LoadFailed, Modal, prompt } from '../components/ui';
import { ImageModelSection, WorkflowsDialog } from './AdminAiImages';
import { NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, SettingsLayout, SettingsPageSkeleton, TextSetting, Toggle, ToggleSetting } from '../components/settings-ui';
import { AccessFields } from './ai/AccessFields';
import { AdminLiveSection } from './ai/live/AdminLive';
import { LinesField, ParamsEditor, PromptField } from './ai/fields';
import { openExternal } from '../lib/util';
import { SandboxStatus, SkillsPanel } from './ai/SkillsPanel';
import { McpPanel } from './ai/McpPanel';
import { AiStatsSection, ConnectionQuotaView } from './AdminAiStats';
import { AdminAiEmbeddings, AdminAiGhostText } from './AdminAiEmbeddings';
import { AdminAiAutomation } from './AdminAiAutomation';

/** Claude Code: older models a plan may still offer, and 1M variants (the sync lists the current ones). */
/** Plans through a CLI on the server (2.32 G): what the admin page names and calls for each. */
type CliKind = 'claude-code' | 'antigravity';
const CLI = {
  'claude-code': {
    program: 'Claude Code',
    size: CLAUDE_CODE_SIZE_MB,
    provider: 'Claude',
    status: (check?: boolean) => api.aiClaudeStatus(check),
    install: () => api.aiClaudeInstall(),
    uninstall: () => api.aiClaudeUninstall(),
  },
  antigravity: {
    program: 'Antigravity CLI',
    size: ANTIGRAVITY_SIZE_MB,
    provider: 'Google',
    status: (check?: boolean) => api.aiAgyStatus(check),
    install: () => api.aiAgyInstall(),
    uninstall: () => api.aiAgyUninstall(),
  },
} as const;
const AGY_ADD_SUGGESTIONS = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'claude-opus-5-5-thinking', 'claude-sonnet-5-5-thinking'];
const CLAUDE_ADD_SUGGESTIONS = ['claude-opus-4-6', 'claude-opus-4-6[1m]', 'claude-opus-4-5', 'claude-sonnet-4-6', 'claude-sonnet-4-6[1m]', 'claude-sonnet-4-5', 'claude-haiku-4-5', 'opus[1m]', 'sonnet[1m]'];

/** Administration → KI: connections to LLM providers, models (access per user / group) and settings. */
/** The pages of the AI tab (beta.4: a register on the left instead of one long page; what belongs together shares one). */
export const AI_PAGES = [
  { id: 'allgemein', label: 'Allgemein', group: 'Grundlagen', icon: <SlidersHorizontal size={15} /> },
  { id: 'verbindungen', label: 'Verbindungen & Modelle', group: 'Grundlagen', icon: <Cable size={15} /> },
  { id: 'websuche', label: 'Websuche', group: 'Funktionen', icon: <Globe size={15} /> },
  { id: 'werkzeuge', label: 'Werkzeuge & Erweiterungen', group: 'Funktionen', icon: <Wrench size={15} /> },
  { id: 'bilder', label: 'Bildgenerierung', group: 'Funktionen', icon: <ImageIcon size={15} /> },
  { id: 'live', label: 'Live-Modus', group: 'Funktionen', icon: <AudioLines size={15} /> },
  { id: 'aufgaben', label: 'Geplante Aufgaben', group: 'Funktionen', icon: <CalendarClock size={15} /> },
  { id: 'aehnlich', label: 'Ähnliche Notizen', group: 'Funktionen', icon: <Sparkles size={15} /> },
  { id: 'schreibvorschlaege', label: 'Schreibvorschläge', group: 'Funktionen', icon: <PenLine size={15} /> },
  { id: 'statistik', label: 'Statistik', group: 'Auswertung', icon: <BarChart3 size={15} /> },
] as const;
export type AiPage = (typeof AI_PAGES)[number]['id'];

export function AiTab({ page: wanted, onPage }: { page?: string; onPage?: (page: AiPage) => void } = {}) {
  const page: AiPage = AI_PAGES.some((p) => p.id === wanted) ? (wanted as AiPage) : 'allgemein';
  // Group headings and icons (the user chose both from the preview).
  const sections = AI_PAGES.map((p, i) => ({ id: p.id, label: t(p.label), icon: p.icon, ...(p.group !== AI_PAGES[i - 1]?.group ? { group: t(p.group) } : {}) }));
  const [data, setData] = useState<{ settings: AiServerSettings; connections: AiConnectionDTO[]; models: AiModelDTO[]; chatgptShareAll?: boolean } | null>(null);
  const [editing, setEditing] = useState<AiConnectionDTO | 'new' | null>(null);
  const [modelDialog, setModelDialog] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<AiConnectionDTO | null>(null);
  const [workflows, setWorkflows] = useState<AiConnectionDTO | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [engines, setEngines] = useState<{ name: string; enabled: boolean }[] | null>(null);
  /** Counts the reloads: the Claude Code panel reads its state again with them (e.g. after installing in the sign-in). */
  const [loads, setLoads] = useState(0);
  /** Model changes in flight per model (W-2): sent one after another, shown at once, rolled back on failure. */
  const modelSync = useRef(new Map<string, ModelSync>());
  const [failed, setFailed] = useState(false);
  const load = () =>
    api
      .aiAdmin()
      .then((d) => {
        setData(d);
        setFailed(false);
        setLoads((n) => n + 1);
      })
      .catch((e) => {
        toastError(e);
        setFailed(true);
      });
  useEffect(() => {
    void load();
  }, []);
  /** The header icon and Spotlight follow right away. */
  const refreshInfo = () =>
    api
      .info()
      .then((info) => useApp.getState().setInfo(info))
      .catch(() => undefined);
  // 2.25.1 (B): the page list right away, placeholders for the settings until they arrive.
  if (!data)
    return (
      <SettingsLayout className="is-page admin-ai-layout" sections={sections} active={page} onSelect={(id) => onPage?.(id as AiPage)}>
        {failed ? <LoadFailed onRetry={() => void load()} /> : <SettingsPageSkeleton groups={[1, 6]} />}
      </SettingsLayout>
    );
  const { settings, connections, models } = data;

  /** Saves a change; true only when it was saved (text fields show "Gespeichert" only then, W-4). */
  const setSettings = async (patch: Parameters<typeof api.updateAiSettings>[0]): Promise<boolean> => {
    try {
      const s = await api.updateAiSettings(patch);
      setData((d) => (d ? { ...d, settings: s } : d));
      void refreshInfo();
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
  /**
   * Changes a model (W-2): shown at once, the requests of one model run one after another (each builds on the one
   * before), and when the last one is through the model shows what the server stored – also after a failure, so a
   * rejected change springs back. True only when this change was saved.
   */
  const patchModel = (id: string, patch: AiModelPatch): Promise<boolean> => {
    let sync = modelSync.current.get(id);
    if (!sync) modelSync.current.set(id, (sync = { queue: Promise.resolve(true), pending: 0, confirmed: null, reload: false, ownDefault: false }));
    const s = sync;
    if (s.pending === 0) {
      s.confirmed = models.find((m) => m.id === id) ?? null;
      s.ownDefault = false;
    }
    if (patch.isDefault !== undefined) s.ownDefault = true;
    s.pending++;
    setData((d) => d && { ...d, models: d.models.map((x) => (x.id === id ? applyModelPatch(x, patch) : patch.isDefault ? { ...x, isDefault: false } : x)) });
    const done = s.queue
      .then(() => api.updateAiModel(id, patch))
      .then(
        (m) => {
          s.confirmed = m;
          void refreshInfo();
          return true;
        },
        (e) => {
          toastError(e);
          // "Standard" also changed the other models; the server knows which one it is.
          if (patch.isDefault) s.reload = true;
          return false;
        },
      )
      .then((ok) => {
        if (--s.pending === 0) {
          const m = s.confirmed;
          // "Standard" of this model comes from the server only when this model's star was clicked; otherwise the
          // list keeps what it shows – another model's star may have taken it after this answer was read.
          if (m) setData((d) => d && { ...d, models: d.models.map((x) => (x.id === id ? (s.ownDefault ? m : { ...m, isDefault: x.isDefault }) : x)) });
          if (s.reload) {
            s.reload = false;
            void load();
          }
        }
        return ok;
      });
    s.queue = done;
    return done;
  };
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

  return (
    <SettingsLayout className="is-page admin-ai-layout" sections={sections} active={page} onSelect={(id) => onPage?.(id as AiPage)}>
    <div className="admin-ai">
      {page === 'allgemein' && (<>
      <SettingsHeading>{t('Ask AI')}</SettingsHeading>
      <ToggleSetting
        name={t('Ask AI aktivieren')}
        desc={t('Chat mit einem Sprachmodell über Spotlight und das Chat-Symbol. Nur für Benutzer mit dem Recht „Ask AI verwenden“.')}
        checked={settings.enabled}
        onChange={(enabled) => void setSettings({ enabled })}
      />

      </>)}
      {page === 'verbindungen' && (<>
      <SettingsHeading>{t('Verbindungen')}</SettingsHeading>
      {connections.length === 0 && (
        <EmptyState
          icon={<Cable size={22} />}
          title={t('Noch keine Verbindung')}
          hint={t('Füge OpenAI, Anthropic, Ollama, einen OpenAI-kompatiblen Server (z. B. llama.cpp), ein ChatGPT-Abo oder dein Claude-Abo hinzu.')}
        />
      )}
      {connections.some((c) => c.type === 'claude-code') && <ClaudeCodePanel key={loads} onUninstalled={() => void load()} />}
      {connections.some((c) => c.type === 'antigravity') && <ClaudeCodePanel kind="antigravity" key={`agy-${loads}`} onUninstalled={() => void load()} />}
      <div className="ai-connections">
        {connections.map((c) => (
          <div key={c.id} className={`ai-connection card ${c.enabled ? '' : 'is-disabled'}`} data-connection={c.name}>
            <div className="ai-connection-main">
              <strong>{c.name}</strong>
              <span className="badge">{t(PROVIDER_BADGES[c.type])}</span>
              {!c.enabled && <span className="badge">{t('deaktiviert')}</span>}
              {c.oauth && <OAuthBadges oauth={c.oauth} />}
              {c.sharedAll && <span className="badge badge-warn">{t('Testmodus: für alle')}</span>}
              {c.access === 'restricted' && <span className="badge" title={t('Nur ausgewählte Benutzer und Gruppen dürfen die Modelle dieser Verbindung verwenden')}>{t('eingeschränkt')}</span>}
              <div className="faint ai-connection-url">
                {c.oauth && c.type === 'antigravity' ? (
                  <>
                    {c.oauth.status === 'connected' ? (c.oauth.email ? t('Angemeldet als {email}', { email: c.oauth.email }) : t('Bei Google angemeldet')) : t('Nicht bei Google angemeldet')}
                    {c.sharedAll ? <> · {t('für alle (Testmodus)')}</> : c.owner && <> · {t('nur für {name}', { name: c.owner.name })}</>} · {t('{n} Modelle', { n: c.modelCount })} ·{' '}
                    <a href={ANTIGRAVITY_USAGE_URL} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(ANTIGRAVITY_USAGE_URL))}>
                      {t('Kontingente bei Google ansehen')} <ExternalLink size={11} />
                    </a>
                  </>
                ) : c.oauth && c.type === 'claude-code' ? (
                  <>
                    {c.oauth.status === 'connected' ? t('Angemeldet als {email}', { email: c.oauth.email || '–' }) : t('Nicht bei Claude angemeldet')}
                    {c.sharedAll ? <> · {t('für alle (Testmodus)')}</> : c.owner && <> · {t('nur für {name}', { name: c.owner.name })}</>} · {t('{n} Modelle', { n: c.modelCount })} ·{' '}
                    <a href={CLAUDE_USAGE_URL} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(CLAUDE_USAGE_URL))}>
                      {t('Nutzung bei Claude ansehen')} <ExternalLink size={11} />
                    </a>
                  </>
                ) : c.oauth ? (
                  <>
                    {c.oauth.status === 'connected'
                      ? t('Angemeldet als {email}', { email: c.oauth.email || '–' })
                      : c.oauth.status === 'reauth' && c.oauth.email
                        ? t('Anmeldung für {email} abgelaufen – bitte neu anmelden', { email: c.oauth.email })
                        : t('Nicht bei ChatGPT angemeldet')}
                    {c.sharedAll ? <> · {t('für alle (Testmodus)')}</> : c.owner && <> · {t('nur für {name}', { name: c.owner.name })}</>} · {t('{n} Modelle', { n: c.modelCount })} ·{' '}
                    <a href={CHATGPT_USAGE_URL} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(CHATGPT_USAGE_URL))}>
                      {t('Nutzung bei ChatGPT ansehen')} <ExternalLink size={11} />
                    </a>
                  </>
                ) : (
                  <>
                    {c.baseUrl}
                    {c.hasKey && <> · {t('Schlüssel {hint}', { hint: c.keyHint })}</>}
                    {c.owner && <> · {t('nur für {name}', { name: c.owner.name })}</>} · {t('{n} Modelle', { n: c.modelCount })}
                  </>
                )}
              </div>
            </div>
            <div className="row" style={{ gap: 4 }}>
              {c.oauth && c.oauth.status !== 'connected' && (
                <button className="btn small primary" disabled={busy !== null} onClick={() => setSignIn(c)}>
                  <LogIn size={14} /> {c.type === 'claude-code' ? t('Bei Claude anmelden') : c.type === 'antigravity' ? t('Bei Google anmelden') : t('Bei ChatGPT anmelden')}
                </button>
              )}
              {c.oauth?.status === 'connected' && (
                <button
                  className="icon-btn"
                  title={t('Abmelden')}
                  aria-label={t('{name} abmelden', { name: c.name })}
                  onClick={async () => {
                    const cli = isCliPlan(c.type);
                    if (!(await confirm({ title: c.type === 'claude-code' ? t('Von Claude abmelden?') : c.type === 'antigravity' ? t('Von Google abmelden?') : t('Von ChatGPT abmelden?'), message: t('„{name}“ kann danach nicht mehr antworten, bis sich ein Admin wieder anmeldet.', { name: c.name }), okLabel: t('Abmelden') }))) return;
                    await run(`out-${c.id}`, async () => {
                      await (cli ? api.aiCliLogout(c.id) : api.aiOAuthLogout(c.id));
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
                  title={t('Aktuelle Anmeldung und Client-ID verwerfen, um ein anderes ChatGPT-Konto zu verbinden')}
                  onClick={async () => {
                    if (!(await confirm({ title: t('ChatGPT-Konto wechseln?'), message: t('Die bestehende Anmeldung und Client-ID für „{name}“ werden zurückgesetzt, sodass du dich mit einem anderen ChatGPT-Konto anmelden kannst.', { name: c.name }), okLabel: t('Zurücksetzen') }))) return;
                    await run(`reset-${c.id}`, async () => {
                      const next = await api.aiOAuthLogout(c.id, { resetClient: true });
                      await load();
                      setSignIn(next);
                    });
                  }}
                >
                  {t('Anderes Konto')}
                </button>
              )}
              {(c.type === 'fal' || c.type === 'replicate' || isCliPlan(c.type)) && (
                <button
                  className="btn small"
                  disabled={busy !== null}
                  title={c.type === 'claude-code' ? t('Ältere Claude-Modelle per voller ID (z. B. claude-opus-4-6) oder Varianten wie opus[1m] hinzufügen') : undefined}
                  onClick={async () => {
                    const id = await prompt({
                      title: t('Modell hinzufügen'),
                      label: c.type === 'fal' ? t('Modell-ID bei fal.ai (z. B. fal-ai/flux/dev)') : c.type === 'antigravity' ? t('Modell-Kürzel aus dem Gemini-Abo (wie „agy models“ es nennt, z. B. gemini-4-neon)') : c.type === 'claude-code' ? t('Modell-ID für Claude Code: volle ID bleibt fest (z. B. claude-opus-4-6), ein Alias wie opus wandert mit; optional [1m]') : t('Modell bei Replicate (Besitzer/Name, optional :Version)'),
                      suggestions: c.type === 'fal' ? FAL_SUGGESTIONS : c.type === 'antigravity' ? AGY_ADD_SUGGESTIONS : c.type === 'claude-code' ? CLAUDE_ADD_SUGGESTIONS : REPLICATE_SUGGESTIONS,
                      okLabel: t('Hinzufügen'),
                    });
                    if (!id?.trim()) return;
                    await run(`add-${c.id}`, async () => {
                      const m = await api.addAiModel(c.id, { modelId: id.trim() });
                      toast(t('„{name}“ hinzugefügt – aktiviere es unter „Modelle“', { name: m.modelId }), 'success');
                      await load();
                    });
                  }}
                >
                  <Plus size={14} /> {t('Modell hinzufügen')}
                </button>
              )}
              {c.type === 'comfyui' && (
                <button className="btn small" disabled={busy !== null} onClick={() => setWorkflows(c)}>
                  <Workflow size={14} /> {t('Workflows')}
                </button>
              )}
              <button
                className="btn small"
                disabled={busy !== null}
                onClick={() =>
                  void run(`test-${c.id}`, async () => {
                    const r = await api.testAiConnection(c.id);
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
                    const r = await api.syncAiModels(c.id);
                    toast(r.added ? t('{n} neue Modelle – aktiviere sie unten', { n: r.added }) : t('Keine neuen Modelle'), r.added ? 'success' : 'info');
                    await load();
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
                  if (!(await confirm({ title: t('Verbindung löschen?'), message: t('„{name}“ und ihre Modelle werden entfernt. Chats bleiben erhalten.', { name: c.name }), okLabel: t('Löschen'), danger: true }))) return;
                  await run(`del-${c.id}`, async () => {
                    await api.deleteAiConnection(c.id);
                    await load();
                    void refreshInfo();
                  });
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
            {/* Own line under name and buttons (full width): next to the buttons it was too narrow (2.32 G). */}
            <ConnectionQuotaView connection={c} auto onChange={(next) => setData((d) => d && { ...d, connections: d.connections.map((x) => (x.id === next.id ? next : x)) })} />
          </div>
        ))}
      </div>
      <button className="btn small" onClick={() => setEditing('new')}>
        <Plus size={14} /> {t('Verbindung hinzufügen')}
      </button>

      <SettingsHeading>{t('Modelle')}</SettingsHeading>
      {models.length === 0 ? (
        <EmptyState icon={<Brain size={22} />} title={t('Noch keine Modelle')} hint={t('Mit „Modelle abrufen“ holst du die Modelle einer Verbindung. Neue Modelle sind zunächst deaktiviert.')} />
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
              <th>{t('Standard')}</th>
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
                      <span className="badge badge-image" title={t('Erzeugt Bilder')}>
                        <ImageIcon size={11} /> {t('Bild')}
                      </span>
                    )}
                  </div>
                  {m.displayName && <div className="faint small-text">{m.modelId}</div>}
                  {(() => {
                    const conn = connections.find((c) => c.id === m.connectionId);
                    if ((isCliPlan(m.connectionType) && !conn?.sharedAll) || (m.connectionType === 'chatgpt' && !conn?.sharedAll && conn?.owner)) {
                      return <span className="badge">{t('nur für {name}', { name: conn?.owner?.name ?? '–' })}</span>;
                    }
                    return m.access === 'restricted' && <span className="badge">{t('eingeschränkt')}</span>;
                  })()}
                </td>
                <td className="hide-mobile faint">{m.connectionName}</td>
                <td>
                  <Toggle label={t('{name} kann Bilder sehen', { name: m.displayName || m.modelId })} checked={m.vision} disabled={m.kind === 'image'} onChange={(vision) => void patchModel(m.id, { vision })} />
                </td>
                <td>
                  <Toggle label={t('{name} kann nachdenken', { name: m.displayName || m.modelId })} checked={m.thinking} disabled={m.kind === 'image'} onChange={(thinking) => void patchModel(m.id, { thinking })} />
                </td>
                <td>
                  {m.kind === 'image' ? (
                    <button
                      className={`icon-btn ${settings.imageGen.defaultModel === m.id ? 'active' : ''}`}
                      aria-pressed={settings.imageGen.defaultModel === m.id}
                      title={t('Als Standard-Bildmodell verwenden')}
                      aria-label={t('{name} als Standard-Bildmodell', { name: m.displayName || m.modelId })}
                      onClick={() => {
                        if (!m.enabled) void patchModel(m.id, { enabled: true });
                        void setSettings({ imageGen: { defaultModel: m.id } });
                      }}
                    >
                      <Star size={15} fill={settings.imageGen.defaultModel === m.id ? 'currentColor' : 'none'} />
                    </button>
                  ) : (
                    <button className={`icon-btn ${m.isDefault ? 'active' : ''}`} aria-pressed={m.isDefault} title={t('Als Standard verwenden')} aria-label={t('{name} als Standard', { name: m.displayName || m.modelId })} onClick={() => void patchModel(m.id, { isDefault: true, enabled: true })}>
                      <Star size={15} fill={m.isDefault ? 'currentColor' : 'none'} />
                    </button>
                  )}
                </td>
                <td>
                  <button className="icon-btn" title={t('Modell einstellen')} aria-label={t('{name} einstellen', { name: m.displayName || m.modelId })} onClick={() => setModelDialog(m.id)}>
                    <Settings2 size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}

      </>)}
      {page === 'allgemein' && (<>
      <SettingsHeading>{t('Standardverhalten')}</SettingsHeading>
      <PromptField name={t('System-Prompt für alle Chats')} desc={t('Gilt für jedes Modell; Modell, Benutzer und Chat können ihn ergänzen.')} value={settings.systemPrompt} onChange={(systemPrompt) => setSettings({ systemPrompt })} placeholder={t('z. B. Antworte auf Deutsch und fasse dich kurz.')} />
      <ParamsEditor value={settings.params} onChange={(params) => setSettings({ params })} />
      <SelectSetting
        name={t('Aufgabenmodell')}
        desc={<>{t('Für Chat-Titel, Suchanfragen, Folgefragen und das Gedächtnis. Ein kleines, schnelles Modell genügt.')}<TaskModelReach modelId={settings.titleModel} /></>}
        value={settings.titleModel}
        options={[['', t('Modell des Chats')], ...models.filter((m) => m.enabled && m.kind !== 'image').map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
        onChange={(titleModel) => void setSettings({ titleModel })}
      />
      {/* 2.25 (R3-O04): only for an Ollama task model without a context length of its own. */}
      {(() => {
        const tm = models.find((m) => m.id === settings.titleModel);
        if (!tm || tm.connectionType !== 'ollama' || tm.params.contextLength) return null;
        return (
          <NumberSetting
            name={t('Kontextlänge für Aufgaben')}
            desc={t('Titel, Folgefragen, Gedächtnis und Vorschläge brauchen wenig Kontext. Ohne Angabe nimmt Ollama seinen Standard (oft 65 536) und belegt damit viel Grafikspeicher. 0 = Ollama entscheidet. Gilt nur, solange das Modell keine eigene Kontextlänge hat.')}
            value={settings.taskContextLength}
            min={0}
            max={262144}
            step={1024}
            unit={t('Tokens')}
            onChange={(taskContextLength) => void setSettings({ taskContextLength })}
          />
        );
      })()}
      <ToggleSetting name={t('Titel automatisch erzeugen')} checked={settings.autoTitle} onChange={(autoTitle) => void setSettings({ autoTitle })} />
      <ToggleSetting name={t('Folgefragen vorschlagen')} desc={t('Drei passende Fragen unter der letzten Antwort. Benutzer können sie abschalten.')} checked={settings.followUps} onChange={(followUps) => void setSettings({ followUps })} />
      <ToggleSetting
        name={t('Gedächtnis erlauben')}
        desc={t('Benutzer können der KI Fakten über sich merken lassen – von Hand oder automatisch aus Chats. Sie sehen und verwalten ihre Einträge selbst.')}
        checked={settings.memory}
        onChange={(memory) => void setSettings({ memory })}
      />
      {/* W-21: the same kind of control and the same options as the user's own setting. */}
      <SegmentedSetting
        name={t('Statusanzeige während der Antwort')}
        desc={t('„Denke nach …“ gilt dann für alle. Beim Claude-Code-Stil („Grübelt …“, „Tüftelt …“) kann jeder Benutzer in seinen Einstellungen zur schlichten Anzeige wechseln.')}
        value={settings.statusMessages ? 'claude' : 'plain'}
        options={[
          { value: 'plain', label: t('„Denke nach …“') },
          { value: 'claude', label: t('Claude-Code-Stil') },
        ]}
        onChange={(v) => void setSettings({ statusMessages: v === 'claude' })}
      />
      <PromptField name={t('Hinweis unter der Eingabe')} value={settings.banner} rows={2} maxLength={500} onChange={(banner) => setSettings({ banner })} placeholder={t('Leer = kein Hinweis')} />
      <LinesField
        name={t('Vorschläge im leeren Chat')}
        desc={t('Ein Vorschlag pro Zeile (höchstens 12). Ein Klick übernimmt ihn in die Eingabe.')}
        value={settings.suggestions}
        max={12}
        maxLength={300}
        onChange={(suggestions) => setSettings({ suggestions })}
      />

      </>)}
      {page === 'websuche' && (<>
      <SettingsHeading>{t('Websuche')}</SettingsHeading>
      <p className="setting-desc">{t('Über eine eigene SearXNG-Instanz. Benutzer schalten die Suche pro Frage ein; die Antwort nennt die Quellen.')}</p>
      <ToggleSetting name={t('Websuche aktivieren')} checked={settings.webSearch.enabled} onChange={(enabled) => void setSettings({ webSearch: { enabled } })} />
      <TextSetting
        name={t('SearXNG-Adresse')}
        desc={t('z. B. http://searxng:8080 oder eine Vorlage mit <query>. In der settings.yml von SearXNG muss das Format „json“ erlaubt sein.')}
        value={settings.webSearch.url}
        placeholder="http://192.168.1.10:8888"
        wide
        onChange={(url) => setSettings({ webSearch: { url: url.trim() } })}
      />
      <TextSetting
        name={t('Suchmaschinen')}
        desc={t('Kommagetrennt, z. B. „bing, duckduckgo web, wikipedia“. Leer: die Standard-Suchmaschinen der Instanz. Was in der SearXNG-Oberfläche eingeschaltet ist, gilt nur für den eigenen Browser (Cookie), nicht für den Vault Server.')}
        value={settings.webSearch.engines}
        placeholder={t('Standard der Instanz')}
        wide
        onChange={(v) => setSettings({ webSearch: { engines: engineText(v) } })}
      />
      <SettingItem name={t('Suchmaschinen der Instanz')} desc={engines ? t('Klick schaltet eine Suchmaschine ein oder aus. Markiert: von der Instanz ohnehin aktiv.') : t('Lädt die Liste der Web-Suchmaschinen aus SearXNG.')}>
        <button
          className="btn small"
          disabled={busy !== null || !settings.webSearch.url}
          onClick={() =>
            void run('engines', async () => {
              setEngines((await api.aiWebSearchEngines()).engines);
            })
          }
        >
          <RefreshCw size={14} /> {t('Verfügbare laden')}
        </button>
      </SettingItem>
      {engines && (
        <div className="ai-engine-list">
          {engines.map((e) => {
            const chosen = engineNames(settings.webSearch.engines);
            const on = chosen.includes(e.name);
            return (
              <button
                key={e.name}
                className={`ai-chip ${on ? 'is-on' : ''}`}
                title={e.enabled ? t('Von der Instanz ohnehin aktiv') : undefined}
                onClick={() => void setSettings({ webSearch: { engines: (on ? chosen.filter((n) => n !== e.name) : [...chosen, e.name]).join(', ') } })}
              >
                {e.name}
                {e.enabled && ' •'}
              </button>
            );
          })}
        </div>
      )}
      <TextSetting
        name={t('Suchsprache')}
        desc={t('Wird an SearXNG übergeben, z. B. „de“, „en“ oder „auto“. Leer: Standard der Instanz.')}
        value={settings.webSearch.language}
        placeholder={t('Standard der Instanz')}
        onChange={(language) => setSettings({ webSearch: { language: language.trim() } })}
      />
      <SettingItem name={t('Verbindung testen')} desc={t('Sucht testweise nach „Wikipedia“ mit den eingetragenen Suchmaschinen.')}>
        <button
          className="btn small"
          disabled={busy !== null || !settings.webSearch.url}
          onClick={() =>
            void run('websearch', async () => {
              const r = await api.testAiWebSearch();
              const blocked = r.unresponsive.length ? ` ${t('Gestört: {list}', { list: r.unresponsive.join('; ') })}` : '';
              if (r.count) toast(t('SearXNG funktioniert: {n} Treffer', { n: r.count }) + blocked, blocked ? 'info' : 'success');
              else toast((blocked ? t('SearXNG findet nichts.') : t('SearXNG antwortet, findet aber nichts – sind Suchmaschinen aktiv?')) + blocked, 'info');
            })
          }
        >
          <Search size={14} /> {t('Testen')}
        </button>
      </SettingItem>
      <NumberSetting name={t('Treffer pro Suche')} value={settings.webSearch.results} min={1} max={20} onChange={(results) => void setSettings({ webSearch: { results } })} />
      <ToggleSetting
        name={t('Seiten lesen')}
        desc={t('Lädt den Text der besten Treffer statt nur der Kurzbeschreibung. Gründlicher, aber langsamer. Seiten im lokalen Netz werden nie geladen.')}
        checked={settings.webSearch.fetchPages}
        onChange={(fetchPages) => void setSettings({ webSearch: { fetchPages } })}
      />
      {settings.webSearch.fetchPages && <NumberSetting name={t('Gelesene Seiten')} value={settings.webSearch.pagesToFetch} min={1} max={10} onChange={(pagesToFetch) => void setSettings({ webSearch: { pagesToFetch } })} />}
      <SegmentedSetting
        name={t('Art der Websuche')}
        desc={t('Als Werkzeug sucht das Modell selbst, so oft es nötig ist – auch während es nachdenkt. Modelle ohne Werkzeuge suchen immer einmal vor der Antwort.')}
        value={settings.webSearch.mode}
        options={[
          { value: 'tool', label: t('Das Modell sucht selbst') },
          { value: 'before', label: t('Einmal vor der Antwort') },
        ]}
        onChange={(mode) => void setSettings({ webSearch: { mode } })}
      />
      {settings.webSearch.mode === 'tool' && (
        <>
          <NumberSetting
            name={t('Suchschritte je Antwort')}
            desc={t('In so vielen Schritten einer Antwort darf das Modell suchen; danach antwortet es mit den Quellen, die es hat. Für Recherchen (Kurse, Ziele) eher höher.')}
            value={settings.webSearch.searchSteps}
            min={1}
            max={AI_SEARCH_STEPS_MAX}
            onChange={(searchSteps) => void setSettings({ webSearch: { searchSteps } })}
          />
          <NumberSetting
            name={t('Suchen je Schritt')}
            desc={t('So viele Suchen auf einmal; weitere wiederholt das Modell im nächsten Schritt. Mehr Suchen belasten die Suchmaschinen hinter SearXNG stärker (Sperren wegen zu vieler Anfragen).')}
            value={settings.webSearch.searchesPerStep}
            min={1}
            max={AI_SEARCHES_PER_STEP_MAX}
            onChange={(searchesPerStep) => void setSettings({ webSearch: { searchesPerStep } })}
          />
        </>
      )}
      <ToggleSetting
        name={t('Suchanfragen formulieren lassen')}
        desc={t('Für die Suche vor der Antwort: Das Aufgabenmodell macht aus der Frage passende Suchbegriffe (auch mit Blick auf den Verlauf). Aus: Die Frage wird direkt gesucht.')}
        checked={settings.webSearch.queryGeneration}
        onChange={(queryGeneration) => void setSettings({ webSearch: { queryGeneration } })}
      />

      </>)}
      {page === 'werkzeuge' && (<>
      <SettingsHeading>{t('Skills')}</SettingsHeading>
      <ToggleSetting
        name={t('Skills aktivieren')}
        desc={t('Anleitungen im Agent-Skills-Format, aufrufbar mit /name im Chat; passende lädt die KI auch selbst.')}
        checked={settings.skills.enabled}
        onChange={(enabled) => void setSettings({ skills: { enabled } })}
      />
      <ToggleSetting
        name={t('Benutzer dürfen eigene Skills anlegen')}
        desc={t('Importieren oder selbst schreiben; nur für sie selbst sichtbar.')}
        checked={settings.skills.userSkills}
        disabled={!settings.skills.enabled}
        onChange={(userSkills) => void setSettings({ skills: { userSkills } })}
      />
      {settings.skills.enabled && <SkillsPanel admin />}

      <SettingsHeading>{t('MCP')}</SettingsHeading>
      <ToggleSetting
        name={t('MCP-Server aktivieren')}
        desc={t('Werkzeuge, Prompts und Ressourcen von Servern nach dem Model Context Protocol.')}
        checked={settings.mcp.enabled}
        onChange={(enabled) => void setSettings({ mcp: { enabled } })}
      />
      <ToggleSetting
        name={t('Server von Benutzern dürfen ins lokale Netz')}
        desc={t('Sonst erreichen eigene Server von Benutzern (Recht „Eigene MCP-Server verbinden“) nur öffentliche Adressen.')}
        checked={settings.mcp.userPrivateHosts}
        disabled={!settings.mcp.enabled}
        onChange={(userPrivateHosts) => void setSettings({ mcp: { userPrivateHosts } })}
      />
      <ToggleSetting
        name={t('Interaktive Ansichten von MCP-Servern (MCP Apps)')}
        desc={t('Werkzeuge, die eine Oberfläche mitbringen, zeigen sie im Chat als Karte. Sie läuft abgeschottet ohne Internet; Aufrufe von Werkzeugen aus der Ansicht brauchen dieselbe Freigabe wie Aufrufe der KI.')}
        checked={settings.mcp.appsEnabled}
        disabled={!settings.mcp.enabled}
        onChange={(appsEnabled) => void setSettings({ mcp: { appsEnabled } })}
      />
      {settings.mcp.enabled && settings.mcp.appsEnabled && (
        <LinesField
          name={t('Erlaubte Adressen für MCP-Apps')}
          desc={t('Eine https-Adresse pro Zeile, z. B. https://api.example.com oder https://*.example.com. Eine Ansicht erreicht nur Adressen, die sie selbst angibt und die hier stehen; leer = kein Internet.')}
          value={settings.mcp.appsCspAllowlist}
          max={100}
          maxLength={300}
          onChange={(appsCspAllowlist) => setSettings({ mcp: { appsCspAllowlist } })}
        />
      )}
      {settings.mcp.enabled && <McpPanel admin />}

      <SettingsHeading>{t('Werkzeuge')}</SettingsHeading>
      <p className="setting-desc">{t('Eingebaute Werkzeuge und Grenzen für Werkzeug-Aufrufe des Modells (Skills, MCP-Server, Code). Aufrufe, die etwas verändern können, muss der Benutzer im Chat erlauben.')}</p>
      <SandboxStatus />
      <ToggleSetting
        name={t('Code ausführen')}
        desc={t('Die KI rechnet und analysiert mit Python oder Bash in der Sandbox (ohne Netz), auch mit Dateien aus dem Chat. Erzeugte Dateien bleiben im Chat. Benutzer schalten es im Eingabefeld unter „Werkzeuge“ ab.')}
        checked={settings.tools.codeEnabled}
        onChange={(codeEnabled) => void setSettings({ tools: { codeEnabled } })}
      />
      <SegmentedSetting
        name={t('Code-Läufe freigeben')}
        desc={t('„Fragen“: Jeder Lauf zeigt den Code und wartet auf „Erlauben“ (Benutzer können „Immer erlauben“ wählen).')}
        value={settings.tools.codeApproval}
        options={[
          { value: 'ask', label: t('Fragen') },
          { value: 'auto', label: t('Ohne Rückfrage') },
        ]}
        disabled={!settings.tools.codeEnabled}
        onChange={(codeApproval) => void setSettings({ tools: { codeApproval } })}
      />
      <ToggleSetting
        name={t('Notizen der Vaults')}
        desc={t('Die KI sucht und liest Notizen in den Vaults des Benutzers (nur lesend, mit seinen Rechten; geschützte Notizen und archivierte Vaults nie).')}
        checked={settings.tools.vaultEnabled}
        onChange={(vaultEnabled) => void setSettings({ tools: { vaultEnabled } })}
      />
      <ToggleSetting
        name={t('Notizen schreiben und Vaults anlegen')}
        desc={t('Die KI darf mit den Rechten des Benutzers Notizen schreiben und neue Vaults anlegen – jedes Mal erst nach seiner Freigabe im Chat.')}
        checked={settings.tools.vaultWriteEnabled}
        disabled={!settings.tools.vaultEnabled}
        onChange={(vaultWriteEnabled) => void setSettings({ tools: { vaultWriteEnabled } })}
      />
      <ToggleSetting
        name={t('Interaktive Ansichten')}
        desc={t('Die KI darf Rechner, Diagramme, Tabellen und Formulare in Antworten setzen und Rückfragen als Formular stellen. Nur eingebaute Bausteine, kein Code des Modells. Ausgeschaltet sehen Benutzer den Schalter nicht.')}
        checked={settings.tools.uiEnabled}
        onChange={(uiEnabled) => void setSettings({ tools: { uiEnabled } })}
      />
      {settings.tools.uiEnabled && (
        <>
          <TextSetting
            name={t('Routen-Server für Karten')}
            desc={t('Optional: Adresse eines OSRM-kompatiblen Servers (z. B. ein eigener OSRM oder https://router.project-osrm.org). Dann folgen Routen auf Karten den Straßen, mit Strecke und Fahrzeit; leer = Luftlinie. Datenschutz: Die Koordinaten der Stopps gehen an diesen Server.')}
            value={settings.routing.url}
            placeholder="http://osrm:5000"
            wide
            type="url"
            validate={(v) => v.trim() === '' || /^https?:\/\/[^\s/]/i.test(v.trim())}
            onChange={(url) => setSettings({ routing: { url: url.trim() } })}
          />
          {settings.routing.url && (
            <SelectSetting
              name={t('Fortbewegung für Routen')}
              desc={t('Gilt, wenn die Karte nichts anderes angibt. Der Server muss das Profil kennen (der öffentliche OSRM-Demoserver rechnet nur mit dem Auto).')}
              value={settings.routing.profile}
              options={[
                ['driving', t('Mit dem Auto')],
                ['cycling', t('Mit dem Fahrrad')],
                ['foot', t('Zu Fuß')],
              ]}
              onChange={(profile) => void setSettings({ routing: { profile: profile as AiRoutingProfile } })}
            />
          )}
        </>
      )}
      <ToggleSetting
        name={t('Mini-Apps mit Code')}
        desc={t('Die KI darf kleine Apps aus HTML und JavaScript schreiben (Spiele, Simulationen, Lernkarten). Sie laufen nur im Browser in einer Sandbox ohne Netz und ohne Zugriff auf die App. Ausgeschaltet sehen Benutzer den Schalter nicht.')}
        checked={settings.tools.appsEnabled}
        onChange={(appsEnabled) => void setSettings({ tools: { appsEnabled } })}
      />
      {settings.tools.appsEnabled && (
        <>
          <ToggleSetting
            name={t('Mini-Apps dürfen die KI fragen')}
            desc={t('Eine Mini-App kann mit vault.ai.ask eine einzelne Frage an ein Modell stellen (z. B. neue Quizfragen), ohne Werkzeuge und ohne Chatverlauf – erst nach der Zustimmung des Benutzers je App, höchstens 10 Fragen pro Minute und 200 pro Tag und App, gezählt in seiner Ratenbegrenzung. Ausgeschaltet sehen Benutzer den Schalter nicht.')}
            checked={settings.tools.appsAiEnabled}
            onChange={(appsAiEnabled) => void setSettings({ tools: { appsAiEnabled } })}
          />
          {settings.tools.appsAiEnabled && (
            <SelectSetting
              name={t('Modell für „stark“')}
              desc={t('Mini-Apps wählen Stufen statt Modellen: „schnell“ = Aufgabenmodell, „standard“ = Modell des Chats bzw. Standardmodell des Benutzers, „stark“ = dieses Modell. Darf ein Benutzer es nicht nutzen, gilt „standard“.')}
              value={settings.tools.appsAiModel}
              options={[['', t('Wie „standard“')], ...models.filter((m) => m.enabled && m.kind !== 'image').map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
              onChange={(appsAiModel) => void setSettings({ tools: { appsAiModel } })}
            />
          )}
        </>
      )}
      <NumberSetting
        name={t('Werkzeugrunden pro Antwort')}
        desc={t('Wie oft das Modell in einer Antwort Werkzeuge aufrufen und mit den Ergebnissen weiterarbeiten darf. Danach antwortet es ohne Werkzeuge; mit „Weiter“ geht es weiter.')}
        value={settings.tools.maxTurns}
        min={1}
        max={50}
        onChange={(maxTurns) => void setSettings({ tools: { maxTurns } })}
      />
      <NumberSetting
        name={t('Werkzeugaufrufe pro Runde')}
        desc={t('Wie viele Werkzeuge das Modell in einer Runde gleichzeitig aufrufen darf, z. B. mehrere Suchen auf einmal.')}
        value={settings.tools.maxCallsPerTurn}
        min={1}
        max={10}
        onChange={(maxCallsPerTurn) => void setSettings({ tools: { maxCallsPerTurn } })}
      />
      <NumberSetting name={t('Zeitlimit pro Aufruf')} value={settings.tools.timeoutSec} min={5} max={600} unit="s" onChange={(timeoutSec) => void setSettings({ tools: { timeoutSec } })} />
      <NumberSetting
        name={t('Warten auf die Freigabe')}
        desc={t('So lange wartet ein Aufruf auf „Erlauben“; danach gilt er als abgelehnt.')}
        value={settings.tools.approvalMinutes}
        min={1}
        max={60}
        unit={t('Minuten')}
        onChange={(approvalMinutes) => void setSettings({ tools: { approvalMinutes } })}
      />

      </>)}
      {page === 'bilder' && (<>
      <SettingsHeading>{t('Bildgenerierung')}</SettingsHeading>
      <p className="setting-desc">{t('Bildmodelle im Chat, das Werkzeug „Bilder“ für Chat-Modelle (auch Claude und ChatGPT), „Bild erzeugen …“ im Editor, der Masken-Editor und die Galerie. Bildmodelle kommen über die Verbindungen: OpenAI und kompatible Dienste, ChatGPT-Abo, Ollama (macOS), Google Gemini, Black Forest Labs, Stability AI, fal.ai, Replicate, ComfyUI und AUTOMATIC1111/Forge.')}</p>
      <ToggleSetting name={t('Bildgenerierung aktivieren')} checked={settings.imageGen.enabled} onChange={(enabled) => void setSettings({ imageGen: { enabled } })} />
      <SelectSetting
        name={t('Standard-Bildmodell')}
        desc={t('Für das Werkzeug „Bilder“ und den Editor, solange Benutzer kein eigenes wählen.')}
        value={settings.imageGen.defaultModel}
        options={[['', t('Erstes freigegebenes Bildmodell')], ...models.filter((m) => m.enabled && m.kind === 'image').map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
        disabled={!settings.imageGen.enabled}
        onChange={(defaultModel) => void setSettings({ imageGen: { defaultModel } })}
      />
      <ToggleSetting
        name={t('Chat-Modelle dürfen Bilder erzeugen')}
        desc={t('Werkzeuge image_generate und image_edit für alle Chat-Modelle mit Werkzeugen. Benutzer schalten es im Eingabefeld unter „Werkzeuge“ ab.')}
        checked={settings.imageGen.tool}
        disabled={!settings.imageGen.enabled}
        onChange={(tool) => void setSettings({ imageGen: { tool } })}
      />
      <SegmentedSetting
        name={t('Bilder der Chat-Modelle freigeben')}
        desc={t('Bilder können bei Cloud-Diensten Geld kosten: „Fragen“ zeigt jeden Aufruf vorher an.')}
        value={settings.imageGen.toolApproval}
        options={[
          { value: 'ask', label: t('Fragen') },
          { value: 'auto', label: t('Ohne Rückfrage') },
        ]}
        disabled={!settings.imageGen.enabled || !settings.imageGen.tool}
        onChange={(toolApproval) => void setSettings({ imageGen: { toolApproval } })}
      />
      <SegmentedSetting
        name={t('Prompt verbessern')}
        desc={t('Das Aufgabenmodell formuliert die Beschreibung aus (auf Englisch, mit dem Verlauf des Chats), bevor das Bild entsteht.')}
        value={settings.imageGen.enhance}
        options={[
          { value: 'optional', label: t('Wählbar im Eingabefeld') },
          { value: 'always', label: t('Immer') },
          { value: 'off', label: t('Aus') },
        ]}
        disabled={!settings.imageGen.enabled}
        onChange={(enhance) => void setSettings({ imageGen: { enhance } })}
      />
      <NumberSetting name={t('Bilder pro Anfrage')} value={settings.imageGen.maxPerRequest} min={1} max={10} disabled={!settings.imageGen.enabled} onChange={(maxPerRequest) => void setSettings({ imageGen: { maxPerRequest } })} />
      <NumberSetting
        name={t('Bilder pro Tag und Benutzer')}
        desc={t('0 = ohne Grenze. Zählt alle Bilder eines Benutzers seit Mitternacht (Zeitzone des Servers, TZ); gelöschte Bilder zählen mit.')}
        value={settings.imageGen.dailyLimit}
        min={0}
        max={100000}
        disabled={!settings.imageGen.enabled}
        onChange={(dailyLimit) => void setSettings({ imageGen: { dailyLimit } })}
      />
      <NumberSetting name={t('Zeitlimit pro Bild')} value={settings.imageGen.timeoutSec} min={10} max={1800} unit="s" disabled={!settings.imageGen.enabled} onChange={(timeoutSec) => void setSettings({ imageGen: { timeoutSec } })} />
      <NumberSetting name={t('Maximale Bildgröße')} value={settings.imageGen.maxSizeMb} min={1} max={100} unit="MB" disabled={!settings.imageGen.enabled} onChange={(maxSizeMb) => void setSettings({ imageGen: { maxSizeMb } })} />
      <ToggleSetting
        name={t('Bilder an Vision-Modelle zurückgeben')}
        desc={t('Ein Chat-Modell, das Bilder sehen kann, bekommt sein Bild zu sehen und kann nachbessern. Kostet mehr Tokens.')}
        checked={settings.imageGen.visionFeedback}
        disabled={!settings.imageGen.enabled}
        onChange={(visionFeedback) => void setSettings({ imageGen: { visionFeedback } })}
      />
      <ToggleSetting name={t('Masken-Editor')} desc={t('Bereiche eines Bildes markieren und neu malen lassen (Inpainting).')} checked={settings.imageGen.maskEditor} disabled={!settings.imageGen.enabled} onChange={(maskEditor) => void setSettings({ imageGen: { maskEditor } })} />

      </>)}
      {page === 'live' && <AdminLiveSection settings={settings} connections={connections} models={models} setSettings={setSettings} />}
      {page === 'allgemein' && (<>

      <SettingsHeading>{t('Dateien & Bilder')}</SettingsHeading>
      <ToggleSetting name={t('Datei-Anhänge erlauben')} desc={t('Text, Code, Markdown, CSV und PDF (als Text) sowie Bilder.')} checked={settings.files.enabled} onChange={(enabled) => void setSettings({ files: { enabled } })} />
      <ToggleSetting name={t('Bilder erlauben')} desc={t('Nur Modelle mit Bild-Unterstützung sehen sie, andere erhalten einen Hinweis.')} checked={settings.images} onChange={(images) => void setSettings({ images })} />
      <NumberSetting name={t('Maximale Dateigröße')} value={settings.files.maxSizeMb} min={1} max={100} unit="MB" onChange={(maxSizeMb) => void setSettings({ files: { maxSizeMb } })} />
      <NumberSetting name={t('Anhänge pro Nachricht')} value={settings.files.maxPerMessage} min={1} max={20} onChange={(maxPerMessage) => void setSettings({ files: { maxPerMessage } })} />
      <NumberSetting
        name={t('Speicherplatz für Dateien je Benutzer')}
        desc={t('Uploads, Bilder der KI und gezeigte Dateien unter „Dateien“. Ist er voll, werden neue Dateien abgelehnt. 0 = unbegrenzt.')}
        value={settings.files.libraryMaxMb}
        min={0}
        max={1000000}
        unit="MB"
        onChange={(libraryMaxMb) => void setSettings({ files: { libraryMaxMb } })}
      />

      <SettingsHeading>{t('Grenzen & Aufbewahrung')}</SettingsHeading>
      <NumberSetting name={t('Nachrichten pro Minute und Benutzer')} value={settings.rateLimitPerMinute} min={1} max={600} onChange={(rateLimitPerMinute) => void setSettings({ rateLimitPerMinute })} />
      <NumberSetting name={t('Gleichzeitige Antworten pro Benutzer')} value={settings.maxParallel} min={1} max={10} onChange={(maxParallel) => void setSettings({ maxParallel })} />
      <NumberSetting
        name={t('Chats aufbewahren')}
        desc={t('Chats, die so lange nicht benutzt wurden, werden gelöscht (angepinnte nie). 0 = unbegrenzt.')}
        value={settings.retentionDays}
        min={0}
        max={3650}
        unit={t('Tage')}
        onChange={(retentionDays) => void setSettings({ retentionDays })}
      />

      </>)}
      {page === 'aufgaben' && <AdminAiAutomation settings={settings} setSettings={setSettings} />}
      {page === 'aehnlich' && <AdminAiEmbeddings settings={settings} connections={connections} setSettings={setSettings} />}
      {page === 'schreibvorschlaege' && <AdminAiGhostText settings={settings} models={models} setSettings={setSettings} />}
      {page === 'statistik' && <AiStatsSection connections={connections} />}

      {editing && (
        <ConnectionDialog
          connection={editing === 'new' ? null : editing}
          chatgptShareAll={!!data.chatgptShareAll}
          onClose={() => setEditing(null)}
          onSaved={async (c, isNew) => {
            setEditing(null);
            // ChatGPT: the models come after the sign-in.
            if (c.oauth && c.oauth.status !== 'connected') {
              await load();
              setSignIn(c);
              return;
            }
            if (isNew) {
              try {
                const r = await api.syncAiModels(c.id);
                toast(t('Verbindung gespeichert: {n} Modelle gefunden – aktiviere sie unter „Modelle“', { n: r.added }), 'success');
              } catch (e) {
                toastError(e);
              }
            }
            await load();
          }}
        />
      )}
      {signIn && isCliPlan(signIn.type) && (
        <ClaudeSignInDialog
          connection={signIn}
          onClose={() => setSignIn(null)}
          onDone={async (c) => {
            setSignIn(null);
            try {
              const r = await api.syncAiModels(c.id);
              toast(c.type === 'antigravity' ? t('Bei Google angemeldet: {n} Modelle gefunden – aktiviere sie unter „Modelle“', { n: r.added }) : t('Bei Claude angemeldet: {n} Modelle gefunden – aktiviere sie unter „Modelle“', { n: r.added }), 'success');
            } catch (e) {
              toastError(e);
            }
            await load();
          }}
        />
      )}
      {signIn && !isCliPlan(signIn.type) && (
        <ChatgptSignInDialog
          connection={signIn}
          onClose={() => setSignIn(null)}
          onDone={async (c) => {
            setSignIn(null);
            try {
              const r = await api.syncAiModels(c.id);
              toast(t('Bei ChatGPT angemeldet: {n} Modelle gefunden – aktiviere sie unter „Modelle“', { n: r.added }), 'success');
            } catch (e) {
              toastError(e);
            }
            await load();
          }}
        />
      )}
      {workflows && (
        <WorkflowsDialog
          connection={workflows}
          onClose={() => setWorkflows(null)}
          onChanged={() => {
            void load();
            void refreshInfo();
          }}
        />
      )}
      {modelDialog && (
        <ModelDialog
          owner={connections.find((c) => c.id === models.find((m) => m.id === modelDialog)?.connectionId)?.owner ?? null}
          sharedAll={!!connections.find((c) => c.id === models.find((m) => m.id === modelDialog)?.connectionId)?.sharedAll}
          connectionRestricted={connections.find((c) => c.id === models.find((m) => m.id === modelDialog)?.connectionId)?.access === 'restricted'}
          model={models.find((m) => m.id === modelDialog)!}
          fallback={settings.params}
          onClose={() => setModelDialog(null)}
          onPatch={(p) => patchModel(modelDialog, p)}
          onDelete={async () => {
            await api.deleteAiModel(modelDialog);
            setModelDialog(null);
            await load();
            void refreshInfo();
          }}
        />
      )}
    </div>
    </SettingsLayout>
  );
}

function ConnectionDialog({ connection, chatgptShareAll = false, onClose, onSaved }: { connection: AiConnectionDTO | null; chatgptShareAll?: boolean; onClose: () => void; onSaved: (c: AiConnectionDTO, isNew: boolean) => void }) {
  const [type, setType] = useState<AiProviderType>(connection?.type ?? 'openai');
  const [name, setName] = useState(connection?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [headers, setHeaders] = useState(
    Object.entries(connection?.headers ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
  );
  const [saving, setSaving] = useState(false);
  const me = useApp((s) => s.user);
  const isLegacyChatgpt = connection?.type === 'chatgpt' && !connection.owner && !connection.sharedAll;
  /** The owner's id, '*' for everyone (test mode), or '' for legacy unscoped ChatGPT. */
  const [ownerId, setOwnerId] = useState(connection?.sharedAll ? '*' : isLegacyChatgpt ? '' : (connection?.owner?.id ?? me?.id ?? ''));
  const [people, setPeople] = useState<UserSummary[] | null>(null);
  const [shareAllowed, setShareAllowed] = useState(false);
  // 2.25.1: who may use the connection's models (on top of each model's own access).
  const [access, setAccess] = useState<{ access: 'all' | 'restricted'; users: string[]; groups: string[] }>(() => ({ access: connection?.access ?? 'all', users: connection?.users ?? [], groups: connection?.groups ?? [] }));
  // W-6: what the form started with – closing asks before typed input is thrown away.
  const [initial] = useState(() => ({ type, name, baseUrl, enabled, headers, ownerId, access: JSON.stringify(access) }));
  const dirty =
    type !== initial.type ||
    name !== initial.name ||
    baseUrl !== initial.baseUrl ||
    enabled !== initial.enabled ||
    headers !== initial.headers ||
    ownerId !== initial.ownerId ||
    apiKey !== '' ||
    removeKey ||
    JSON.stringify(access) !== initial.access;
  // Plans through a CLI (Claude Code, Antigravity) or ChatGPT subscription: one owner or test-mode share-all.
  const claude = isCliPlan(type);
  const plan = isPlanConnection(type);
  const effectiveShareAllowed = type === 'chatgpt' ? chatgptShareAll : shareAllowed;
  useEffect(() => {
    if (plan && !people) api.userDirectory().then(setPeople).catch(toastError);
  }, [plan, people]);
  useEffect(() => {
    if (claude)
      CLI[type as CliKind]
        .status()
        .then((s) => setShareAllowed(s.shareAllAllowed))
        .catch(() => undefined);
  }, [claude, type]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const h: Record<string, string> = {};
    for (const line of headers.split('\n')) {
      const i = line.indexOf(':');
      if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const input = {
      name: name.trim() || AI_PROVIDER_LABELS[type].split(' ')[0],
      type,
      baseUrl: baseUrl.trim() || AI_DEFAULT_URLS[type],
      enabled,
      headers: h,
      ...(plan ? {} : removeKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(plan ? (ownerId === '*' ? { ownerId: null, sharedAll: true } : { ownerId: ownerId || null, sharedAll: false }) : {}),
    };
    setSaving(true);
    try {
      const accessChanged = JSON.stringify(access) !== initial.access;
      let c = connection ? await api.updateAiConnection(connection.id, { ...input, ...(accessChanged ? access : {}) }) : await api.createAiConnection(input);
      // A new connection gets its access in a second step (the create input has none).
      if (!connection && access.access === 'restricted') c = await api.updateAiConnection(c.id, access);
      onSaved(c, !connection);
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };
  const urlField = (
    <div className="field">
      <label htmlFor="aic-url">{t('Basis-URL')}</label>
      <input id="aic-url" className="input" type="url" value={baseUrl} placeholder={AI_DEFAULT_URLS[type]} onChange={(e) => setBaseUrl(e.target.value)} />
      <p className="hint">
        {type === 'ollama'
          ? t('Im Docker-Container erreichst du Ollama auf dem Host meist über http://host.docker.internal:11434 oder die IP des Servers. Bildmodelle (z. B. x/z-image-turbo) laufen bei Ollama bisher nur unter macOS.')
          : type === 'openai'
            ? t('Für llama.cpp, vLLM oder LM Studio die Adresse des Servers, z. B. http://192.168.1.10:8080/v1. Bildmodelle wie gpt-image-1 erkennt der Server am Namen.')
            : type === 'comfyui'
              ? t('Adresse von ComfyUI, z. B. http://192.168.1.10:8188. Checkpoints werden zu Bildmodellen; eigene Workflows lädst du nach dem Speichern unter „Workflows“ hoch.')
              : type === 'sdwebui'
                ? t('Adresse der WebUI mit --api, z. B. http://192.168.1.10:7860. Mit --api-auth trägst du „nutzer:passwort“ als Schlüssel ein.')
                : type === 'bfl'
                  ? t('Leer lassen für https://api.bfl.ai; regional auch https://api.eu.bfl.ai oder https://api.us.bfl.ai.')
                  : type === 'google'
                    ? t('Leer lassen für die Gemini-API. Chat-Modelle und die Bildmodelle (Nano Banana) kommen über dieselbe Verbindung.')
                    : t('Leer lassen für die offizielle API.')}
      </p>
    </div>
  );
  return (
    <Modal
      title={connection ? t('Verbindung bearbeiten') : t('Verbindung hinzufügen')}
      size="lg"
      onClose={onClose}
      dirty={dirty && !saving}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="ai-connection-form" disabled={saving}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="ai-connection-form" className="modal-body" onSubmit={submit}>
        <div className="field">
          <label htmlFor="aic-type">{t('Anbieter')}</label>
          <select id="aic-type" className="input" value={type} onChange={(e) => setType(e.target.value as AiProviderType)}>
            {AI_PROVIDER_TYPES.map((p) => (
              <option key={p} value={p}>
                {t(AI_PROVIDER_LABELS[p])}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="aic-name">{t('Name')}</label>
          <input id="aic-name" className="input" maxLength={80} value={name} placeholder={t(AI_PROVIDER_LABELS[type]).split(' ')[0]} onChange={(e) => setName(e.target.value)} />
        </div>
        {type === 'chatgpt' && (
          <p className="hint">
            {t('Nutzt das Kontingent eines ChatGPT-Plus- oder Pro-Abos („Sign in with ChatGPT“ von OpenAI) statt eines API-Schlüssels. Nach dem Speichern meldest du dich einmal bei ChatGPT an; alle Benutzer mit Zugriff auf die Modelle teilen sich dann dieses Abo. Den Verbrauch zeigt ChatGPT unter Einstellungen → Nutzung.')}
          </p>
        )}
        {type === 'antigravity' && (
          <>
            <p className="hint">
              {t('Nutzt dein Google-AI-Pro- oder Ultra-Abo über die offizielle Antigravity CLI von Google, die der Server dafür einmalig lädt (rund {mb} MB). Die Gemini CLI bedient private Abos seit Juni 2026 nicht mehr. Die Modelle dieser Verbindung sieht nur der Inhaber; Google-Workspace-Konten enthalten kein Antigravity.', { mb: ANTIGRAVITY_SIZE_MB })}
            </p>
            <p className="hint ai-test-warning">
              {t('Hinweis: Laut den Antigravity-Bedingungen ist der Zugriff „über Software von Dritten“ ein Vertragsbruch; Google hat dafür schon Konten gesperrt (Antigravity und Gemini CLI zugleich). Der Server startet nur das unveränderte Programm von Google – das Risiko trägt der Inhaber des Kontos. Google darf die Gespräche außerdem zum Verbessern seiner Modelle auswerten.')}
            </p>
          </>
        )}
        {plan && (
          <>
            {type === 'claude-code' && (
              <p className="hint">
                {t('Nutzt dein Claude-Pro- oder Max-Abo über das offizielle Claude-Code-Programm, das der Server dafür einmalig lädt (rund {mb} MB). Anthropic erlaubt ein Abo nur für die eigene Person: Die Modelle dieser Verbindung sieht nur der Inhaber, egal welcher Zugriff beim Modell eingestellt ist.', { mb: CLAUDE_CODE_SIZE_MB })}
              </p>
            )}
            <div className="field">
              <label htmlFor="aic-owner">{t('Gehört zu')}</label>
              <select id="aic-owner" className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                {(effectiveShareAllowed || ownerId === '*') && <option value="*">{t('Alle (nur Test)')}</option>}
                {type === 'chatgpt' && (isLegacyChatgpt || ownerId === '') && <option value="">{t('Alle (Altbestand)')}</option>}
                {(people ?? (me ? [{ id: me.id, displayName: me.displayName, username: me.username } as UserSummary] : [])).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName || u.username} (@{u.username})
                  </option>
                ))}
              </select>
              {((connection?.owner && ownerId !== connection.owner.id) || (connection?.sharedAll && ownerId !== '*')) && <p className="hint">{t('Beim Wechsel des Inhabers wird das bisherige Konto abgemeldet.')}</p>}
              {ownerId === '*' && (
                <p className="hint ai-test-warning">
                  {effectiveShareAllowed
                    ? type === 'antigravity'
                      ? t('Testmodus (AI_ANTIGRAVITY_SHARE_ALL): Alle Benutzer mit Zugriff auf die Modelle nutzen dieses Gemini-Abo. Nur für Tests verwenden – im Echtbetrieb gehört ein Abo einer Person.')
                      : type === 'chatgpt'
                        ? t('Testmodus (AI_CHATGPT_SHARE_ALL): Alle Benutzer mit Zugriff auf die Modelle nutzen dieses ChatGPT-Abo. Nur für Tests verwenden – im Echtbetrieb gehört ein Abo einer Person.')
                        : t('Testmodus (AI_CLAUDE_SHARE_ALL): Alle Benutzer mit Zugriff auf die Modelle nutzen dieses Claude-Abo. Anthropic erlaubt das im Echtbetrieb nicht – nur für Tests verwenden.')
                    : t('Der Server läuft nicht mehr im Testmodus. Bitte einen Inhaber wählen.')}
                </p>
              )}
            </div>
            {claude && <ClaudeCodePanel compact kind={type as CliKind} />}
          </>
        )}
        {!plan && urlField}
        {!plan && (
          <div className="field">
            <label htmlFor="aic-key">{t('API-Schlüssel')}</label>
            <input
              id="aic-key"
              className="input"
              type="password"
              autoComplete="off"
              value={apiKey}
              disabled={removeKey}
              placeholder={connection?.hasKey ? t('Unverändert ({hint})', { hint: connection.keyHint }) : type === 'ollama' || type === 'comfyui' ? t('Meist nicht nötig') : type === 'sdwebui' ? t('nutzer:passwort (nur mit --api-auth)') : 'sk-…'}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {connection?.hasKey && <ToggleSetting name={t('Gespeicherten Schlüssel entfernen')} checked={removeKey} onChange={setRemoveKey} />}
            <p className="hint">{t('Wird verschlüsselt gespeichert und nie an Browser oder Apps übertragen.')}</p>
          </div>
        )}
        {!claude && (
          <details className="field">
            <summary>{t('Erweitert')}</summary>
            {type === 'chatgpt' && urlField}
            <label htmlFor="aic-headers">{t('Zusätzliche Header (eine Zeile pro Header, „Name: Wert“)')}</label>
            <textarea id="aic-headers" className="input" rows={3} value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder="HTTP-Referer: https://vault.example.com" />
          </details>
        )}
        <ToggleSetting name={t('Verbindung aktiv')} checked={enabled} onChange={setEnabled} />
        {(!plan || ownerId === '*' || (type === 'chatgpt' && ownerId === '')) && (
          <div className="ai-connection-access">
            <SettingsHeading>{t('Zugriff')}</SettingsHeading>
            <p className="hint">{t('Gilt zusätzlich zum Zugriff jedes Modells: Ein Modell verwenden darf nur, wer die Verbindung und das Modell verwenden darf. Embeddings (Admin › Embeddings) und der Sprach-Server des Live-Modus laufen über den Server und sind davon nicht betroffen.')}</p>
            <AccessFields what={t('die Modelle dieser Verbindung')} access={access.access} users={access.users} groups={access.groups} onChange={(p) => setAccess((a) => ({ ...a, ...p }))} />
          </div>
        )}
      </form>
    </Modal>
  );
}

function ModelDialog({
  model,
  owner,
  sharedAll,
  connectionRestricted,
  fallback,
  onClose,
  onPatch,
  onDelete,
}: {
  model: AiModelDTO;
  owner: AiConnectionDTO['owner'];
  sharedAll: boolean;
  /** 2.25.1: the connection itself is restricted (its access applies on top). */
  connectionRestricted?: boolean;
  fallback: AiParams;
  onClose: () => void;
  /** Shown at once by the caller (W-2); true when saved. */
  onPatch: (p: AiModelPatch) => Promise<boolean>;
  onDelete: () => Promise<void>;
}) {
  return (
    <Modal
      title={model.displayName || model.modelId}
      size="lg"
      onClose={onClose}
      className="ai-model-dialog"
      footer={
        <>
          <button
            className="btn danger solid"
            onClick={async () => {
              if (await confirm({ title: t('Modell entfernen?'), message: t('Es taucht beim nächsten „Modelle abrufen“ deaktiviert wieder auf.'), okLabel: t('Entfernen'), danger: true })) await onDelete().catch(toastError);
            }}
          >
            <Trash2 size={14} /> {t('Modell entfernen')}
          </button>
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <p className="setting-desc ai-dialog-intro">
          {model.modelId} · {model.connectionName}
        </p>
        <ToggleSetting name={t('Aktiv')} checked={model.enabled} onChange={(enabled) => void onPatch({ enabled })} />
        <TextSetting name={t('Anzeigename')} value={model.displayName} placeholder={model.modelId} onChange={(displayName) => onPatch({ displayName })} />
        {!isImageOnlyType(model.connectionType) && model.connectionType !== 'anthropic' && !isCliPlan(model.connectionType) && (
          <ToggleSetting
            name={t('Erzeugt Bilder')}
            desc={t('Ein Bildmodell antwortet im Chat mit Bildern und steht dem Werkzeug „Bilder“ und dem Editor zur Verfügung. Erkannt wird es am Namen bzw. an den Angaben des Anbieters.')}
            checked={model.kind === 'image'}
            onChange={(on) => void onPatch({ kind: on ? 'image' : 'chat' })}
          />
        )}
        {model.kind === 'image' ? (
          <ImageModelSection model={model} onPatch={onPatch} />
        ) : (
          <>
            <ToggleSetting name={t('Kann Bilder sehen')} checked={model.vision} onChange={(vision) => void onPatch({ vision })} />
            <ToggleSetting
              name={t('Kann nachdenken')}
              desc={t('Reasoning-Modelle (z. B. Qwen 3, DeepSeek R1, Claude): Benutzer können das Nachdenken pro Frage ein- und ausschalten.')}
              checked={model.thinking}
              onChange={(thinking) => void onPatch({ thinking })}
            />
            <PromptField name={t('System-Prompt des Modells')} value={model.systemPrompt} onChange={(systemPrompt) => onPatch({ systemPrompt })} />
            <SettingsHeading>{t('Parameter')}</SettingsHeading>
            <ParamsEditor value={model.params} fallback={fallback} onChange={(params) => onPatch({ params })} />
          </>
        )}
        <SettingsHeading>{t('Zugriff')}</SettingsHeading>
        {model.connectionType === 'claude-code' && !sharedAll ? (
          <p className="hint">{t('Nur {name} – ein Claude-Abo darf laut Anthropic nur von seinem Inhaber genutzt werden. Den Inhaber legst du in der Verbindung fest.', { name: owner?.name ?? '–' })}</p>
        ) : model.connectionType === 'antigravity' && !sharedAll ? (
          <p className="hint">{t('Nur {name} – ein Gemini-Abo gehört seinem Inhaber. Den Inhaber legst du in der Verbindung fest.', { name: owner?.name ?? '–' })}</p>
        ) : model.connectionType === 'chatgpt' && !sharedAll && owner ? (
          <p className="hint">{t('Nur {name} – ein ChatGPT-Abo gehört seinem Inhaber. Den Inhaber legst du in der Verbindung fest.', { name: owner.name })}</p>
        ) : (
          <>
            {sharedAll && <p className="hint ai-test-warning">{model.connectionType === 'chatgpt' ? t('Testmodus: Dieses ChatGPT-Abo ist für alle freigegeben. Es gilt der Zugriff unten – nur für Tests, nicht für den Echtbetrieb.') : t('Testmodus: Dieses Claude-Abo ist für alle freigegeben. Es gilt der Zugriff unten – nur für Tests, nicht für den Echtbetrieb.')}</p>}
            {/* The model is updated at once (patchModel), so each click builds on the one before. */}
            {connectionRestricted && <p className="hint">{t('Die Verbindung „{name}“ ist eingeschränkt: Es gilt zusätzlich ihr Zugriff (Verbindung bearbeiten).', { name: model.connectionName })}</p>}
            <AccessFields what={t('das Modell')} access={model.access} users={model.users} groups={model.groups} onChange={(p) => void onPatch(p)} />
          </>
        )}
      </div>
    </Modal>
  );
}

/** Model changes of one model on their way to the server (see `patchModel`). */
interface ModelSync {
  queue: Promise<boolean>;
  pending: number;
  /** What the server stored last – shown when nothing is pending any more. */
  confirmed: AiModelDTO | null;
  /** A failed "Standard" change: the whole list is read again. */
  reload: boolean;
  /** This model's own "Standard" changed in the pending run: then the server's `isDefault` is shown at the end. */
  ownDefault: boolean;
}

/** A change shown before the server confirms it; the server merges `params` and `image` the same way. */
function applyModelPatch(m: AiModelDTO, p: AiModelPatch): AiModelDTO {
  const { params, image, ...rest } = p;
  return { ...m, ...rest, params: params ? { ...m.params, ...params } : m.params, image: image ? { ...(m.image ?? {}), ...image } : m.image };
}

const formatDateTime = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

const PROVIDER_BADGES: Record<AiProviderType, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  ollama: 'Ollama',
  chatgpt: 'ChatGPT',
  'claude-code': 'Claude-Abo',
  antigravity: 'Gemini-Abo',
  google: 'Gemini',
  bfl: 'FLUX (BFL)',
  stability: 'Stability AI',
  fal: 'fal.ai',
  replicate: 'Replicate',
  comfyui: 'ComfyUI',
  sdwebui: 'SD WebUI',
};

/** Sign-in state and plan limit of a ChatGPT connection. */
function OAuthBadges({ oauth }: { oauth: NonNullable<AiConnectionDTO['oauth']> }) {
  return (
    <>
      {oauth.status === 'connected' ? (
        <span className="badge badge-ok">{t('Verbunden')}</span>
      ) : oauth.status === 'reauth' ? (
        <span className="badge badge-warn">{t('Neu anmelden nötig')}</span>
      ) : (
        <span className="badge">{t('Nicht angemeldet')}</span>
      )}
      {oauth.limitHitAt && (
        <span className="badge badge-warn" title={t('Das Limit gilt, bis das Abo wieder antwortet.')}>
          {t('Limit erreicht seit {time}', { time: formatDateTime(oauth.limitHitAt) })}
        </span>
      )}
    </>
  );
}

/**
 * Sign-in with ChatGPT in two steps: open OpenAI's page in a new tab, then paste the address the browser
 * ends up on (OpenAI only sends it to 127.0.0.1, which does not load – that is expected).
 */
function ChatgptSignInDialog({ connection, onClose, onDone }: { connection: AiConnectionDTO; onClose: () => void; onDone: (c: AiConnectionDTO) => void }) {
  const [started, setStarted] = useState(false);
  const [callback, setCallback] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    try {
      const { url } = await api.aiOAuthStart(connection.id);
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
      onDone(await api.aiOAuthComplete(connection.id, callback.trim()));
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
          <button className="btn primary" type="submit" form="chatgpt-signin-form" disabled={busy || !callback.trim()}>
            {t('Verbinden')}
          </button>
        </>
      }
    >
      <form id="chatgpt-signin-form" className="modal-body chatgpt-signin" onSubmit={submit}>
        <ol className="signin-steps">
          <li>
            <p>{t('Melde dich mit dem ChatGPT-Konto an, dessen Abo „{name}“ nutzen soll, und bestätige die Freigabe.', { name: connection.name })}</p>
            <button type="button" className={`btn ${started ? '' : 'primary'}`} onClick={() => void start()}>
              <ExternalLink size={14} /> {started ? t('Anmeldeseite erneut öffnen') : t('Anmeldeseite öffnen')}
            </button>
          </li>
          <li>
            <p>
              {t('Danach landet der Browser auf einer Seite, die nicht lädt ({address} …). Das ist richtig so: Kopiere die vollständige Adresse aus der Adresszeile und füge sie hier ein.', {
                address: CHATGPT_REDIRECT_URI,
              })}
            </p>
            <label htmlFor="chatgpt-callback" className="sr-only">
              {t('Adresse nach der Anmeldung')}
            </label>
            <textarea
              id="chatgpt-callback"
              className="input"
              rows={3}
              spellCheck={false}
              placeholder={`${CHATGPT_REDIRECT_URI}?code=…&state=…`}
              value={callback}
              onChange={(e) => setCallback(e.target.value)}
            />
          </li>
        </ol>
        <p className="hint">{t('Die Zugangsdaten bleiben verschlüsselt auf dem Server; Browser und Apps sehen sie nie. Abmelden geht jederzeit über die Verbindung.')}</p>
      </form>
    </Modal>
  );
}

/**
 * Claude Code in the data volume: install (about 250 MB, from npm), the installed version, and updates when
 * npm has a newer one. While it installs the status is polled.
 */
function ClaudeCodePanel({ compact = false, onUninstalled, kind = 'claude-code' }: { compact?: boolean; onUninstalled?: () => void; kind?: CliKind }) {
  const cli = CLI[kind];
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const load = (check = false) =>
    cli
      .status(check)
      .then(setStatus)
      .catch(toastError);
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!status?.installing) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [status?.installing]);
  if (!status) return null;
  const install = async () => {
    try {
      setStatus(await cli.install());
    } catch (e) {
      toastError(e);
    }
  };
  /** Removes the program and every sign-in from the data folder; the connections stay (signed out). */
  const uninstall = async () => {
    const agy = kind === 'antigravity';
    const ok = await confirm({
      title: agy ? t('Antigravity CLI deinstallieren?') : t('Claude Code deinstallieren?'),
      message: agy
        ? t('Die Antigravity CLI wird aus dem Datenordner gelöscht. Alle Gemini-Abo-Verbindungen werden dabei abgemeldet; die Verbindungen selbst und ihre Modelle bleiben. Laufende Antworten brechen ab. Später lässt sie sich wieder installieren.')
        : t('Claude Code wird aus dem Datenordner gelöscht. Alle Claude-Abo-Verbindungen werden dabei abgemeldet; die Verbindungen selbst und ihre Modelle bleiben. Laufende Antworten brechen ab. Später lässt es sich wieder installieren.'),
      okLabel: t('Deinstallieren'),
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    try {
      setStatus(await cli.uninstall());
      toast(agy ? t('Die Antigravity CLI wurde deinstalliert') : t('Claude Code wurde deinstalliert'), 'success');
      onUninstalled?.();
    } catch (e) {
      toastError(e);
    } finally {
      setRemoving(false);
    }
  };
  return (
    <div className="claude-code-panel" data-testid={kind === 'antigravity' ? 'antigravity' : 'claude-code'}>
      <div className="grow">
        <strong>{cli.program}</strong>{' '}
        {status.installing ? (
          <span className="faint">{status.installed ? t('wird aktualisiert …') : t('wird installiert … (rund {mb} MB)', { mb: cli.size })}</span>
        ) : status.installed ? (
          <>
            <span className="faint">{t('Version {v}', { v: status.installed })}</span>{' '}
            {status.updateAvailable ? <span className="badge badge-warn">{t('Update auf {v} verfügbar', { v: status.latest ?? '' })}</span> : status.latest && <span className="badge badge-ok">{t('aktuell')}</span>}
          </>
        ) : (
          <span className="faint">{t('nicht installiert')}</span>
        )}
        {!compact && !status.installed && !status.installing && <div className="hint">{kind === 'antigravity' ? t('Wird für Gemini-Abo-Verbindungen gebraucht und im Datenordner gespeichert, nicht im Image.') : t('Wird für Claude-Abo-Verbindungen gebraucht und im Datenordner gespeichert, nicht im Image.')}</div>}
      </div>
      {status.installing ? (
        <RefreshCw size={16} className="spin" aria-label={t('Läuft …')} />
      ) : !status.installed ? (
        <button type="button" className="btn small primary" onClick={() => void install()}>
          <Download size={14} /> {kind === 'antigravity' ? t('Antigravity CLI installieren (~{mb} MB)', { mb: cli.size }) : t('Claude Code installieren (~{mb} MB)', { mb: cli.size })}
        </button>
      ) : status.updateAvailable ? (
        <button type="button" className="btn small primary" onClick={() => void install()}>
          <Download size={14} /> {t('Aktualisieren')}
        </button>
      ) : (
        <button
          type="button"
          className="btn small"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await load(true);
            setChecking(false);
          }}
        >
          <RefreshCw size={14} className={checking ? 'spin' : ''} /> {t('Nach Updates suchen')}
        </button>
      )}
      {!compact && status.installed && !status.installing && (
        <button type="button" className="btn small danger solid" disabled={removing} onClick={() => void uninstall()} title={kind === 'antigravity' ? t('Antigravity CLI deinstallieren') : t('Claude Code deinstallieren')} aria-label={kind === 'antigravity' ? t('Antigravity CLI deinstallieren') : t('Claude Code deinstallieren')}>
          <Trash2 size={14} /> <span className="hide-mobile">{t('Deinstallieren')}</span>
        </button>
      )}
      {status.error && !status.installing && <div className="error">{t('Installation fehlgeschlagen: {error}', { error: status.error })}</div>}
    </div>
  );
}

/**
 * Sign-in to the Claude plan: the server starts Claude Code's own login, the admin opens Anthropic's page,
 * signs in with the plan's account and pastes the code Anthropic shows; Claude Code keeps the login itself.
 */
function ClaudeSignInDialog({ connection, onClose, onDone }: { connection: AiConnectionDTO; onClose: () => void; onDone: (c: AiConnectionDTO) => void }) {
  const kind: CliKind = connection.type === 'antigravity' ? 'antigravity' : 'claude-code';
  const agy = kind === 'antigravity';
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const tick = () =>
      CLI[kind]
        .status()
        .then((s) => live && setStatus(s))
        .catch(() => undefined);
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const start = async () => {
    setStarting(true);
    try {
      const { url } = await api.aiCliLoginStart(connection.id);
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
      onDone(await api.aiCliLoginComplete(connection.id, code.trim()));
    } catch (err) {
      toastError(err);
      setStarted(false);
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  const ready = !!status?.installed && !status.installing;
  return (
    <Modal
      title={agy ? t('Bei Google anmelden') : t('Bei Claude anmelden')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="claude-signin-form" disabled={busy || !started || !code.trim()}>
            {t('Verbinden')}
          </button>
        </>
      }
    >
      <form id="claude-signin-form" className="modal-body chatgpt-signin" onSubmit={submit}>
        {!ready && <ClaudeCodePanel compact kind={kind} />}
        <ol className="signin-steps">
          <li>
            <p>
              {agy
                ? connection.sharedAll
                  ? t('Melde dich mit dem Google-Testkonto an (AI Pro oder Ultra). Im Testmodus nutzen es alle Benutzer mit Zugriff auf die Modelle.')
                  : t('Melde dich mit dem Google-Konto von {name} an (AI Pro oder Ultra, kein Workspace-Konto).', { name: connection.owner?.name ?? '–' })
                : connection.sharedAll
                ? t('Melde dich mit dem Claude-Testkonto an (Pro oder Max) und bestätige die Freigabe für Claude Code. Im Testmodus nutzen es alle Benutzer mit Zugriff auf die Modelle.')
                : t('Melde dich mit dem Claude-Konto von {name} an (Pro oder Max) und bestätige die Freigabe für Claude Code.', { name: connection.owner?.name ?? '–' })}
            </p>
            <button type="button" className={`btn ${started ? '' : 'primary'}`} disabled={!ready || starting} onClick={() => void start()}>
              <ExternalLink size={14} /> {started ? t('Anmeldeseite erneut öffnen') : t('Anmeldeseite öffnen')}
            </button>
          </li>
          <li>
            <p>{agy ? t('Google zeigt danach einen Code an. Kopiere ihn (oder die ganze Adresse der Seite) und füge ihn hier ein.') : t('Anthropic zeigt danach einen Code an. Kopiere ihn und füge ihn hier ein.')}</p>
            <label htmlFor="claude-code-input" className="sr-only">
              {agy ? t('Code von Google') : t('Code von Anthropic')}
            </label>
            <input id="claude-code-input" className="input" spellCheck={false} autoComplete="off" disabled={!started} placeholder={agy ? t('Code von Google') : t('Code von Anthropic')} value={code} onChange={(e) => setCode(e.target.value)} />
          </li>
        </ol>
        <p className="hint">
          {agy
            ? t('Die Anmeldung speichert die Antigravity CLI selbst im Datenordner des Servers; der Vault Server reicht den Code nur weiter und behält ihn nicht. Abmelden geht jederzeit über die Verbindung.')
            : t('Die Anmeldung speichert Claude Code selbst im Datenordner des Servers; der Vault Server reicht den Code nur weiter und behält ihn nicht. Abmelden geht jederzeit über die Verbindung.')}
        </p>
      </form>
    </Modal>
  );
}

/** Engine names from the comma-separated setting. */
function engineNames(text: string): string[] {
  return text
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** The setting written uniformly ("bing,  Yandex" → "bing, yandex"). */
const engineText = (text: string) => [...new Set(engineNames(text))].join(', ');

/**
 * R2-01: a warning under the task model when its server does not accept connections (a local Ollama switched off).
 * Titles, memories and follow-ups then fail at once; nothing switches to another model on its own.
 */
function TaskModelReach({ modelId }: { modelId: string }) {
  const [status, setStatus] = useState<AiTaskModelStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const check = () => {
    setChecking(true);
    api
      .aiTaskModelStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
      .finally(() => setChecking(false));
  };
  useEffect(() => {
    setStatus(null);
    if (modelId) check();
  }, [modelId]);
  if (!modelId || !status || status.modelId !== modelId) return null;
  if (status.reachable !== false) {
    // R3-O04: the task model and the default model push each other out of the VRAM (seen in Ollama's list of loaded models).
    if (!status.vram) return null;
    const gb = (b: number) => `${(b / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })} GB`;
    // Ollama shows only the loaded model's size: name the one that is known instead of "9,7 GB + ?" (R3-U).
    const { taskBytes, mainBytes } = status.vram;
    const sizes = taskBytes && mainBytes ? `${gb(taskBytes)} + ${gb(mainBytes)}` : taskBytes ? t('„{name}“ allein {size}', { name: status.name, size: gb(taskBytes) }) : mainBytes ? t('„{name}“ allein {size}', { name: status.vram.mainName, size: gb(mainBytes) }) : '?';
    return (
      <span className="hint ai-test-warning task-model-vram" role="status">
        {t('„{name}“ und das Standardmodell „{main}“ passen nicht zusammen in den Grafikspeicher von „{connection}“ ({sizes}): sie verdrängen sich gegenseitig, die nächste Antwort startet langsamer.', {
          name: status.name,
          main: status.vram.mainName,
          connection: status.connection,
          sizes,
        })}{' '}
        {t('Tipp: kleinere Kontextlänge beim Standardmodell oder für Aufgaben, ein kleineres Aufgabenmodell, oder „Modell des Chats“ wählen (dann laufen Aufgaben über das geladene Modell, nur etwas langsamer).')}{' '}
        <button type="button" className="link-btn" disabled={checking} onClick={check}>
          {t('Erneut prüfen')}
        </button>
      </span>
    );
  }
  return (
    <span className="hint ai-test-warning task-model-reach" role="status">
      {t('„{name}“ ist nicht erreichbar ({error}). Titel, Gedächtnis und Folgefragen fallen aus, bis „{connection}“ wieder antwortet – es wird nicht auf ein anderes Modell gewechselt.', {
        name: status.name,
        error: status.error ?? '?',
        connection: status.connection,
      })}{' '}
      <button type="button" className="link-btn" disabled={checking} onClick={check}>
        {t('Erneut prüfen')}
      </button>
    </span>
  );
}
