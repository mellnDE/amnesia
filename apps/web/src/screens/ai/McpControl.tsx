import { useRef, useState } from 'react';
import { usePopover } from '../../lib/use-popover';
import { useFitInView } from './fit-pop';
import { Globe, Image as ImageIcon, Library, Lock, NotebookText, Plug, Sparkles, SquareTerminal, Wrench, LayoutDashboard, AppWindow, FolderSearch } from 'lucide-react';
import { t, type AiMcpUserServer, type AiToolSwitches } from '@vault/shared';
import { api, IS_NATIVE } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';
import { openExternal } from '../../lib/util';
import { Toggle } from '../../components/settings-ui';
import { loadAi, useAi } from './store';
import { useSettings } from '../../lib/settings';

/** Stable empty list for store selectors (a new [] per call would render forever). */
const NO_SERVERS: AiMcpUserServer[] = [];

/** Whether a server is on for the next question: the user's choice in this session, else the server's default. */
export const mcpOn = (s: AiMcpUserServer, override: Record<string, boolean>) => override[s.id] ?? s.defaultOn;

/**
 * Signs in at an MCP server (OAuth): the provider's page in a popup (system browser in the apps); the callback page
 * tells the app, then the configuration loads again. `start` asks the server for the page.
 */
export async function mcpSignIn(start: () => Promise<{ url: string }>, onDone: () => void) {
  try {
    const { url } = await start();
    if (!url) {
      onDone();
      return;
    }
    if (IS_NATIVE) {
      openExternal(url);
      toast(t('Melde dich im Browser an und komm dann zurück.'));
      // The system browser cannot message the app: look again a few times.
      for (const ms of [5000, 15_000, 30_000, 60_000]) setTimeout(onDone, ms);
      return;
    }
    const popup = window.open(url, 'vault-mcp-oauth', 'width=560,height=720');
    const done = (e: MessageEvent) => {
      // Only the callback page of this server (same origin) counts.
      if (e.origin !== location.origin || e.data?.type !== 'vault-mcp-oauth') return;
      window.removeEventListener('message', done);
      if (e.data.ok) toast(t('Angemeldet'), 'success');
      onDone();
    };
    window.addEventListener('message', done);
    if (!popup) {
      window.removeEventListener('message', done);
      openExternal(url);
    }
  } catch (e) {
    toastError(e);
  }
}

/**
 * "Vor jeder Antwort suchen" (Vault-Wissen, K2; moved here from its own button with B-16): the input knows the state,
 * since it depends on the place and the chat's folder and goes along with the question. No tool the model calls.
 */
export interface KnowledgeSwitch {
  on: boolean;
  toggle: () => void;
  /** Where it searches (panel: this vault, else all vaults). */
  title: string;
  desc: string;
}

/** A built-in tool in the popover: what it is, whether it can be used, the user's default. */
interface BuiltIn {
  key: keyof AiToolSwitches | 'knowledge';
  icon: React.ReactNode;
  name: string;
  desc: string;
  /** Why it cannot be used now (greyed out). */
  off: string | null;
  fallback: boolean;
  /** Not one of the question's tool switches (`knowledge`). */
  own?: KnowledgeSwitch;
}

/** What the tools of the input are and switches for them (the chip below and the live mode's panel; beta.4). */
function useToolRows(knowledge?: KnowledgeSwitch) {
  const servers = useAi((s) => s.config?.mcp?.servers ?? NO_SERVERS);
  const override = useAi((s) => s.mcpOverride);
  const tools = useAi((s) => s.toolsOverride);
  const cfg = useAi((s) => s.config);
  const webSearch = useAi((s) => s.webSearch);
  const defaults = useSettings((s) => s.settings.ai);
  const allBuiltIns: BuiltIn[] = [
    ...(cfg?.tools && (cfg.tools.code || (cfg.tools.codeOff && cfg.tools.codeOff !== 'Vom Admin abgeschaltet'))
      ? [{ key: 'code' as const, icon: <SquareTerminal size={14} />, name: t('Code ausführen'), desc: t('Python in der Sandbox, mit Freigabe'), off: cfg.tools.code ? null : t(cfg.tools.codeOff ?? ''), fallback: defaults.toolsCode }]
      : []),
    ...(cfg?.tools?.vault ? [{ key: 'vault' as const, icon: <NotebookText size={14} />, name: t('Notizen der Vaults'), desc: t('suchen, lesen, mit Freigabe ändern'), off: null, fallback: defaults.toolsVault }] : []),
    // The library "Dateien" (2.24, `files_search`/`files_read`): only while the admin lets users attach files.
    ...(cfg?.files?.enabled ? [{ key: 'files' as const, icon: <FolderSearch size={14} />, name: t('Dateien durchsuchen'), desc: t('deine Bibliothek „Dateien“: suchen und lesen, nichts ändern'), off: null, fallback: defaults.toolsFiles !== false }] : []),
    ...(knowledge ? [{ key: 'knowledge' as const, icon: <Library size={14} />, name: t('Vor jeder Antwort suchen'), desc: knowledge.desc, off: null, fallback: false, own: knowledge }] : []),
    ...(cfg?.skills?.enabled ? [{ key: 'skills' as const, icon: <Sparkles size={14} />, name: t('Skills automatisch'), desc: t('passende Skills selbst laden'), off: null, fallback: defaults.skillsAuto }] : []),
    ...(cfg?.imageGen?.tool ? [{ key: 'images' as const, icon: <ImageIcon size={14} />, name: t('Bilder erzeugen'), desc: t('mit dem Bildmodell, je nach Admin mit Freigabe'), off: null, fallback: defaults.toolsImages }] : []),
    // Interactive views (2.20): switched off by the admin they do not show at all.
    ...(cfg?.tools?.ui ? [{ key: 'ui' as const, icon: <LayoutDashboard size={14} />, name: t('Interaktive Ansichten'), desc: t('Rechner, Diagramme, Formulare, Rückfragen'), off: null, fallback: defaults.toolsUi }] : []),
    ...(cfg?.tools?.apps ? [{ key: 'apps' as const, icon: <AppWindow size={14} />, name: t('Mini-Apps mit Code'), desc: t('HTML und JavaScript in der Sandbox'), off: null, fallback: defaults.toolsApps }] : []),
  ];
  // Tool families the user's groups do not allow (2.25) are not offered at all (the server refuses them too).
  const builtIns = allBuiltIns.filter((b) => !cfg?.blockedTools?.includes(b.key === 'knowledge' ? 'vault' : b.key));
  const usable = (s: AiMcpUserServer) => !s.needsSignIn || s.signedIn;
  const builtInOn = (b: BuiltIn) => !b.off && (b.own ? b.own.on : (tools[b.key as keyof AiToolSwitches] ?? b.fallback));
  const mcpActive = servers.filter((s) => usable(s) && mcpOn(s, override)).length;
  // What is on, in a fixed order, for the icons on the chip (with the Claude plan, too, since 2.16.0).
  const shown: { key: string; icon: React.ReactNode; name: string }[] = [
    ...(cfg?.webSearch && webSearch ? [{ key: 'web', icon: <Globe size={13} />, name: t('Websuche') }] : []),
    ...builtIns.filter(builtInOn).map((b) => ({ key: b.key, icon: b.icon, name: b.name })),
    ...(mcpActive ? [{ key: 'mcp', icon: <Plug size={13} />, name: mcpActive === 1 ? t('1 MCP-Server') : t('{n} MCP-Server', { n: mcpActive }) }] : []),
  ];
  const any = servers.length > 0 || builtIns.length > 0 || !!cfg?.webSearch;
  return { servers, override, cfg, webSearch, builtIns, usable, builtInOn, mcpActive, shown, any };
}

/**
 * The switches of the tools: web search, the built-in tools and the MCP servers, each for this and the next
 * questions, and "Anmelden" where a sign-in is missing. In the input's popover and in the live mode (beta.4).
 */
export function ToolList({ head = t('Werkzeuge für deine Fragen'), knowledge }: { head?: string; knowledge?: KnowledgeSwitch }) {
  const { servers, override, cfg, webSearch, builtIns, usable, builtInOn } = useToolRows(knowledge);
  const set = (id: string, on: boolean) => useAi.setState({ mcpOverride: { ...useAi.getState().mcpOverride, [id]: on } });
  const setTool = (key: keyof AiToolSwitches, on: boolean) => useAi.setState({ toolsOverride: { ...useAi.getState().toolsOverride, [key]: on } });
  return (
    <>
      <div className="ai-mcp-head">{head}</div>
      {cfg?.webSearch && (
        <div className="ai-mcp-row is-builtin" data-tool="web">
          <Globe size={14} />
          <span className="ai-mcp-name">
            {t('Websuche')}
            <span className="ai-mcp-desc">{t('aktuelle Infos aus dem Netz')}</span>
          </span>
          <Toggle label={t('Websuche')} checked={webSearch} onChange={(on) => useAi.setState({ webSearch: on })} />
        </div>
      )}
      {builtIns.map((b) => (
        <div key={b.key} className={`ai-mcp-row is-builtin ${b.off ? 'is-off' : ''}`} data-tool={b.key} title={b.off ?? b.own?.title}>
          {b.icon}
          <span className="ai-mcp-name">
            {b.name}
            <span className="ai-mcp-desc">{b.off ?? b.desc}</span>
          </span>
          <Toggle label={b.name} checked={builtInOn(b)} disabled={!!b.off} onChange={(on) => (b.own ? b.own.toggle() : setTool(b.key as keyof AiToolSwitches, on))} />
        </div>
      ))}
      {(builtIns.length > 0 || cfg?.webSearch) && servers.length > 0 && (
        <>
          <div className="ai-mcp-sep" />
          <div className="ai-mcp-head">{t('MCP-Server')}</div>
        </>
      )}
      {servers.map((s) => (
        <div key={s.id} className="ai-mcp-row">
          {usable(s) ? <Plug size={14} /> : <Lock size={14} />}
          <span className="ai-mcp-name">
            {s.name}
            {s.scope === 'own' && <span className="faint"> · {t('eigener')}</span>}
          </span>
          {usable(s) ? (
            <Toggle label={t('„{name}“ verwenden', { name: s.name })} checked={mcpOn(s, override)} onChange={(on) => set(s.id, on)} />
          ) : (
            <button type="button" className="link-btn" onClick={() => void mcpSignIn(() => api.startAiMcpOAuth(s.id), () => void loadAi())}>
              {t('Anmelden')}
            </button>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * Tools in the input (2.14, variant "chip" chosen by the user; built-in tools added in the 2.14.0 follow-up, list
 * variant A; web search moved in with 2.15.0, variant III): the chip shows the icons of what is on and opens the
 * switches of ToolList.
 */
export function McpControl({ knowledge }: { knowledge?: KnowledgeSwitch }) {
  const { shown, mcpActive, any } = useToolRows(knowledge);
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  useFitInView(pop, open);
  const box = useRef<HTMLDivElement>(null);
  usePopover(box, open, () => setOpen(false));
  if (!any) return null;
  const count = shown.length - (mcpActive ? 1 : 0) + mcpActive;
  return (
    <div ref={box} className="ai-mcp">
      <button
        type="button"
        className={`ai-chip ai-tools-chip ${shown.length ? 'is-on' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={shown.length ? t('Werkzeuge: {list}', { list: shown.map((x) => x.name).join(', ') }) : t('Werkzeuge')}
        title={t('Werkzeuge für deine Fragen')}
        onClick={() => setOpen(!open)}
      >
        <Wrench size={14} />
        <span>{t('Werkzeuge')}</span>
        {/* Narrow input (container query): only the wrench with the number of tools on (each MCP server counts). */}
        {count > 0 && (
          <span className="ai-tools-count" aria-hidden="true">
            {count}
          </span>
        )}
        {shown.length > 0 && (
          <span className="ai-tools-icons" aria-hidden="true">
            {shown.map((x) => (
              <span key={x.key} data-tool={x.key}>
                {x.icon}
              </span>
            ))}
          </span>
        )}
      </button>
      {open && (
        <div ref={pop} className="ai-think-pop ai-mcp-pop" role="dialog" aria-label={t('Werkzeuge für deine Fragen')}>
          <ToolList knowledge={knowledge} />
        </div>
      )}
    </div>
  );
}
