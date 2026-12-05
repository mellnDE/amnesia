import { useEffect, useState } from 'react';
import { Brain, Check, ChevronDown, ChevronRight, FolderInput, FolderPlus, KeyRound, Loader2, MoreHorizontal, Pencil, Plus, Sparkles, Tag, Trash2, Volume2, X } from 'lucide-react';
import { isPlanConnection, AI_MEMORY_CATEGORY_DESC_MAX, AI_MEMORY_CATEGORY_NAME_MAX, AI_MEMORY_MAX, AI_MEMORY_OWN_CATEGORY_MAX, AI_MEMORY_TOPIC_MAX, locale, READ_ALOUD_RATES, t, tn, type AiClientConfig, type AiEffort, type AiMemoryCategory, type AiMemoryCategoryDTO, type AiMemoryDTO, type AiToolGrantDTO, type UserSettings } from '@vault/shared';
import { api } from '../../lib/connection';
import { toast, toastError, useApp } from '../../lib/store';
import { flushSettings, updateSettings, useSettings } from '../../lib/settings';
import { confirm, EmptyState, Modal, openMenu, prompt, Skeleton } from '../../components/ui';
import { NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, SettingsPageSkeleton, ToggleSetting } from '../../components/settings-ui';
import { OptionalNumber, PromptField } from './fields';
import { useAi } from './store';
import { EFFORT_NAMES } from './effort';
import { SkillsPanel } from './SkillsPanel';
import { HelpersPage } from './HelpersSettings';
import { McpPanel } from './McpPanel';
import { toolSourceName } from './chat-ui';
import { ImportChatsDialog } from './ChatImport';
import { GhostTextSettings } from '../GhostTextSettings';
import { OwnConnectionsPage } from './OwnConnectionsPage';
import { loadMemoryCategories, memoryCategoryLabel, setMemoryCategories, useMemoryCategories } from './memory-categories';

/** The sub-pages of Einstellungen → Ask AI (2.18.1, U-8), like the register of Administration → KI. */
export type AiSettingsPage = 'answers' | 'tools' | 'helpers' | 'suggestions' | 'connections' | 'live' | 'images' | 'memory';

/**
 * The newest config this app has seen, per user (2.25.1, B): the settings dialog opens with it instead of an empty
 * page that fills in a moment later (entries popped in and pushed the rest down). It is refreshed on every open.
 */
let lastConfig: { userId: string; config: AiClientConfig } | null = null;
const knownConfig = (): AiClientConfig | null => {
  const userId = useApp.getState().user?.id;
  if (!userId) return null;
  if (lastConfig?.userId === userId) return lastConfig.config;
  return useAi.getState().config;
};

/**
 * Loads the config once in the background after signing in (2.25.1, Prüfbericht P2-a): the very first open of
 * Einstellungen › Ask AI then shows the right number of pages at once – before, a guessed placeholder row could appear
 * and go again, and the list below moved.
 */
export function prefetchAiConfig() {
  const userId = useApp.getState().user?.id;
  if (!userId || knownConfig()) return;
  api
    .aiConfig()
    .then((config) => {
      if (useApp.getState().user?.id === userId && !lastConfig) lastConfig = { userId, config };
    })
    .catch(() => {});
}

/**
 * What the server offers for Ask AI (models, tools, live mode …); loaded while `enabled`. `loading`: nothing known
 * yet (show placeholders); after a failed request `config` stays `null` and `loading` is `false`.
 */
export function useAiClientConfigState(enabled = true): { config: AiClientConfig | null; loading: boolean } {
  const [state, setState] = useState(() => {
    const config = knownConfig();
    return { config, loading: !config };
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const userId = useApp.getState().user?.id;
    api
      .aiConfig()
      .then((config) => {
        if (userId) lastConfig = { userId, config };
        if (alive) setState({ config, loading: false });
      })
      .catch(() => alive && setState({ config: null, loading: false }));
    return () => {
      alive = false;
    };
  }, [enabled]);
  // The dialog stays mounted while closed: what became known meanwhile (e.g. in the chat) counts from the first frame.
  const config = state.config ?? (enabled ? knownConfig() : null);
  return { config, loading: !config && state.loading };
}

/** What the server offers for Ask AI; `null` while loading or when it failed (see `useAiClientConfigState`). */
export function useAiClientConfig(enabled = true): AiClientConfig | null {
  return useAiClientConfigState(enabled).config;
}

/** Stand-in for a sub-page of Einstellungen → Ask AI while the config loads: a heading and setting rows. */
export function AiSettingsSkeleton() {
  return <SettingsPageSkeleton groups={[5, 3]} />;
}

/** Einstellungen → Ask AI: personal defaults for every chat and the memory, one sub-page at a time. */
export function AiSettingsSection({ page, config }: { page: AiSettingsPage; config: AiClientConfig | null }) {
  switch (page) {
    case 'answers':
      return <AnswersPage config={config} />;
    case 'tools':
      return <ToolsPage config={config} />;
    case 'helpers':
      return <HelpersPage config={config} />;
    case 'suggestions':
      return <GhostTextSettings config={config} />;
    case 'connections':
      return config?.canManageOwnConnections ? <OwnConnectionsPage config={config} /> : null;
    case 'live':
      return config?.live ? <LivePage config={config} /> : null;
    case 'images':
      return config?.imageGen ? <ImagesPage config={config} /> : null;
    case 'memory':
      return config?.memory ? <MemorySection /> : null;
  }
}

const setAi = (patch: Partial<UserSettings['ai']>) => updateSettings({ ai: patch });
/** For fields with "Gespeichert" (W-16): sends the change right away, `true` only once the server took it. */
const saveAi = (patch: Partial<UserSettings['ai']>): Promise<boolean> => {
  updateSettings({ ai: patch });
  return flushSettings();
};

/** Antworten: model, instructions, how answers look, and the chat itself. */
function AnswersPage({ config }: { config: AiClientConfig | null }) {
  const ai = useSettings((s) => s.settings.ai);
  const set = setAi;
  const thinkingModels = config?.models.some((m) => m.thinking) ?? false;
  return (
    <div>
      <SettingsHeading>{t('Antworten')}</SettingsHeading>
      <SelectSetting
        name={t('Standardmodell')}
        desc={t('Für neue Chats. Im Chat kannst du jederzeit wechseln.')}
        value={ai.defaultModel}
        options={[['', t('Standard des Servers')], ...(config?.models ?? []).filter((m) => m.kind !== 'image').map((m) => [m.id, m.name] as [string, string])]}
        onChange={(defaultModel) => set({ defaultModel })}
      />
      <PromptField
        name={t('Über mich & Anweisungen')}
        desc={t('Wird jedem Chat mitgegeben, z. B. wer du bist, wie du angesprochen werden möchtest oder wie Antworten aussehen sollen. Variablen wie {{CURRENT_DATE}} oder {{USER_NAME}} werden ersetzt.')}
        value={ai.systemPrompt}
        maxLength={5000}
        placeholder={t('z. B. Ich studiere Informatik. Antworte knapp und mit Beispielen.')}
        onChange={(systemPrompt) => saveAi({ systemPrompt })}
      />
      <OptionalNumber name={t('Temperatur')} desc={t('Leer = Standard des Modells. 0 = präzise, höher = kreativer.')} value={ai.temperature} min={0} max={2} step={0.05} onChange={(temperature) => saveAi({ temperature })} />
      <OptionalNumber name={t('Max. Tokens der Antwort')} desc={t('Leer = Standard des Modells.')} value={ai.maxTokens} min={1} max={1_000_000} onChange={(maxTokens) => saveAi({ maxTokens })} />

      <SettingsHeading>{t('Während der Antwort')}</SettingsHeading>
      {config?.webSearch && (
        <ToggleSetting
          name={t('Websuche standardmäßig an')}
          desc={t('Neue Fragen durchsuchen das Web; in der Eingabe schaltest du das pro Frage um.')}
          checked={ai.webSearch}
          onChange={(webSearch) => {
            set({ webSearch });
            useAi.setState({ webSearch });
          }}
        />
      )}
      {thinkingModels && (
        <ToggleSetting
          name={t('Modelle denken nach')}
          desc={t('Modelle, die es können, überlegen vor der Antwort. Aus = schnellere, kürzere Antworten. In der Eingabe pro Frage umschaltbar.')}
          checked={ai.think}
          onChange={(think) => {
            set({ think });
            useAi.setState({ think: null });
          }}
        />
      )}
      {thinkingModels && ai.think && (
        <SelectSetting
          name={t('Gründlichkeit')}
          desc={t('Standard für neue Fragen; mit dem Regler in der Eingabe pro Frage änderbar. „Maximal“ nur bei Modellen, die es anbieten (sonst „Hoch“).')}
          value={ai.effort}
          options={(Object.keys(EFFORT_NAMES) as AiEffort[]).map((e) => [e, t(EFFORT_NAMES[e])])}
          onChange={(effort) => {
            set({ effort });
            useAi.setState({ effort: null });
          }}
        />
      )}
      <SegmentedSetting
        name={t('Statusanzeige während der Antwort')}
        desc={t('Wie das Modell zeigt, dass es nachdenkt oder schreibt; der Claude-Code-Stil wechselt zwischen Wörtern wie „Grübelt …“ und „Tüftelt …“. Mit Gedanken klappt ein Pfeil den Denkprozess auf.')}
        value={ai.statusMessages ? 'claude' : 'plain'}
        options={[
          { value: 'plain', label: t('„Denke nach …“') },
          { value: 'claude', label: t('Claude-Code-Stil') },
        ]}
        onChange={(v) => set({ statusMessages: v === 'claude' })}
      />
      <ToggleSetting name={t('Gedanken ausgeklappt zeigen')} desc={t('Beim Nachdenken laufen die Gedanken unter der Statusanzeige mit, danach bleiben sie offen. Sonst klappst du sie mit dem Pfeil auf.')} checked={ai.showReasoning} onChange={(showReasoning) => set({ showReasoning })} />
      {config?.followUps && <ToggleSetting name={t('Folgefragen vorschlagen')} desc={t('Drei passende Fragen unter der letzten Antwort.')} checked={ai.followUps} onChange={(followUps) => set({ followUps })} />}
      <ToggleSetting name={t('Titel automatisch erzeugen')} desc={t('Nach der ersten Antwort bekommt der Chat einen kurzen Titel.')} checked={ai.autoTitle} onChange={(autoTitle) => set({ autoTitle })} />

      <SettingsHeading>{t('Chat')}</SettingsHeading>
      <SegmentedSetting
        name={t('Senden mit')}
        desc={ai.enterSends ? t('Shift+Enter beginnt eine neue Zeile.') : t('Enter beginnt eine neue Zeile.')}
        value={ai.enterSends ? 'enter' : 'mod'}
        options={[
          { value: 'enter', label: 'Enter' },
          { value: 'mod', label: t('Strg/⌘+Enter') },
        ]}
        onChange={(v) => set({ enterSends: v === 'enter' })}
      />
      {/* 2.22: what the send key does while an answer runs; the other one is Ctrl/⌘ with it (with "Strg/⌘+Enter" as the
          send key: Ctrl/⌘+Shift+Enter, see enterAction in queue-goal.ts). */}
      <SegmentedSetting
        name={ai.enterSends ? t('Enter während einer Antwort') : t('Strg/⌘+Enter während einer Antwort')}
        desc={
          ai.enterWhileBusy === 'interrupt'
            ? t('Sofort unterbrechen: Die Antwort stoppt, deine Nachricht geht als Korrektur raus. Mit {key} reihst du ein.', { key: ai.enterSends ? t('Strg/⌘+Enter') : t('Strg/⌘+Shift+Enter') })
            : t('Einreihen: Die Nachricht wartet und geht nach der Antwort raus. Mit {key} unterbrichst du sofort.', { key: ai.enterSends ? t('Strg/⌘+Enter') : t('Strg/⌘+Shift+Enter') })
        }
        value={ai.enterWhileBusy ?? 'queue'}
        options={[
          { value: 'queue', label: t('Einreihen') },
          { value: 'interrupt', label: t('Sofort unterbrechen') },
        ]}
        onChange={(enterWhileBusy) => set({ enterWhileBusy })}
      />
      <ToggleSetting name={t('Breite Chat-Ansicht')} desc={t('Nutzt mehr Platz für lange Antworten und Code.')} checked={ai.wide} onChange={(wide) => set({ wide })} />
      <ToggleSetting name={t('Begrüßung im leeren Chat')} desc={t('Dieselbe Begrüßung wie auf der Startseite.')} checked={ai.greeting} onChange={(greeting) => set({ greeting })} />
      {config?.automation?.goals && (
        <NumberSetting
          name={t('Ziele: höchstens Runden')}
          desc={t('Standard für /goal. Ist das Budget aufgebraucht, hält das Ziel an und du kannst es verlängern.')}
          value={Math.min(ai.goalTurns ?? 10, config.automation.maxGoalTurns)}
          min={1}
          max={config.automation.maxGoalTurns}
          unit={t('Runden')}
          onChange={(goalTurns) => set({ goalTurns })}
        />
      )}
      <ImportSetting />
      <p className="setting-desc">
        {t('„Ask AI in der Suche“ stellst du unter „Suche“ ein.')}{' '}
        <button type="button" className="link-btn" onClick={() => useApp.getState().openSettings('spotlight')}>
          {t('Zur Suche')}
        </button>
      </p>
      <ReadAloudSettings config={config} />
    </div>
  );
}

/**
 * Vorlesen (2.19, K8): the live mode's voice (same voices as in a conversation) or the browser's, and the speed.
 * Without the live mode only the speed is offered (the browser reads).
 */
function ReadAloudSettings({ config }: { config: AiClientConfig | null }) {
  const ai = useSettings((s) => s.settings.ai);
  const live = config?.live ?? null;
  const rates = READ_ALOUD_RATES as readonly number[];
  return (
    <>
      <SettingsHeading>{t('Vorlesen')}</SettingsHeading>
      {live && (
        <SegmentedSetting
          name={t('Stimme zum Vorlesen')}
          desc={t('„Vorlesen“ unter Antworten und „Notiz vorlesen“ nutzen dieselben Stimmen wie das Live-Gespräch. Ist sie nicht erreichbar, liest die Browser-Stimme.')}
          value={ai.readAloud}
          options={[
            { value: 'live', label: t('Live-Stimme') },
            { value: 'browser', label: t('Browser') },
          ]}
          onChange={(readAloud) => setAi({ readAloud })}
        />
      )}
      {live && ai.readAloud === 'live' && <LiveVoice voices={live.voices} value={ai.liveVoice} onChange={(liveVoice) => setAi({ liveVoice })} />}
      <SegmentedSetting
        name={t('Tempo')}
        value={rates.includes(ai.readAloudRate) ? ai.readAloudRate : 1}
        options={rates.map((r) => ({ value: r, label: `${r.toLocaleString(locale())}×` }))}
        onChange={(readAloudRate) => setAi({ readAloudRate })}
      />
    </>
  );
}

/** Chats from a ChatGPT or Claude.ai export (2.19, K10): opens the import dialog. */
function ImportSetting() {
  const [open, setOpen] = useState(false);
  return (
    <SettingItem name={t('Chats importieren')} desc={t('Chats aus einem ChatGPT- oder Claude-Export (ZIP-Datei oder conversations.json) mit Verlauf und Varianten übernehmen.')}>
      <button className="btn" onClick={() => setOpen(true)}>
        {t('Importieren …')}
      </button>
      {open && <ImportChatsDialog onClose={() => setOpen(false)} />}
    </SettingItem>
  );
}

/** Werkzeuge & Skills: skills, tools, MCP servers and the tools allowed for good. */
function ToolsPage({ config }: { config: AiClientConfig | null }) {
  const mcpShown = !!config?.mcp && (config.mcp.servers.length > 0 || config.mcp.own);
  const [mcpReady, setMcpReady] = useState(false);
  const ai = useSettings((s) => s.settings.ai);
  const set = setAi;
  return (
    <div>
      {config?.skills?.enabled && (
        <>
          <SkillsPanel canAdd={config.skills.userSkills} />
          <ToggleSetting
            name={t('Skills automatisch nutzen')}
            desc={t('Die KI sieht Name und Beschreibung deiner aktiven Skills und lädt einen, wenn er zur Frage passt. Aus: nur mit /name.')}
            checked={ai.skillsAuto}
            onChange={(skillsAuto) => set({ skillsAuto })}
          />
        </>
      )}
      {(config?.tools?.code || config?.tools?.vault || config?.tools?.ui || config?.tools?.apps || config?.files.enabled) && (
        <>
          <SettingsHeading>{t('Werkzeuge')}</SettingsHeading>
          {config?.tools?.ui && (
            <ToggleSetting
              name={t('Interaktive Ansichten')}
              desc={t('Die KI darf Rechner, Diagramme, Tabellen und Formulare in die Antwort setzen und dir Rückfragen stellen. Nur eingebaute Bausteine, kein Code. Im Eingabefeld unter „Werkzeuge“ je Frage umschaltbar.')}
              checked={ai.toolsUi}
              onChange={(toolsUi) => set({ toolsUi })}
            />
          )}
          {config?.tools?.apps && (
            <ToggleSetting
              name={t('Mini-Apps mit Code')}
              desc={t('Für Spiele, Simulationen und Lernkarten schreibt die KI HTML und JavaScript. Das läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten.')}
              checked={ai.toolsApps}
              onChange={(toolsApps) => set({ toolsApps })}
            />
          )}
          {config?.tools?.apps && config.tools.appsAi && (
            <ToggleSetting
              name={t('Mini-Apps dürfen die KI fragen')}
              desc={t('Eine Mini-App kann dem Modell einzelne Fragen stellen, z. B. für neue Quizfragen. Jede App fragt dich vorher, die Fragen siehst du unter der App. Daten aus dem Vault gehen nur mit, wenn die App sie ausdrücklich angibt.')}
              checked={ai.toolsAppsAi}
              disabled={!ai.toolsApps}
              onChange={(toolsAppsAi) => set({ toolsAppsAi })}
            />
          )}
          {config?.tools.code && (
            <ToggleSetting
              name={t('Code ausführen')}
              desc={t('Die KI darf Python oder Bash in einer Sandbox ohne Netz ausführen, z. B. zum Rechnen oder für Diagramme aus deinen Dateien. Jeden Lauf erlaubst du vorher. Im Eingabefeld unter „Werkzeuge“ je Frage umschaltbar.')}
              checked={ai.toolsCode}
              onChange={(toolsCode) => set({ toolsCode })}
            />
          )}
          {config?.tools.vault && (
            <ToggleSetting
              name={t('Notizen der Vaults')}
              desc={t('Die KI darf deine Notizen durchsuchen und lesen (nur lesend; geschützte Notizen und archivierte Vaults nie).')}
              checked={ai.toolsVault}
              onChange={(toolsVault) => set({ toolsVault })}
            />
          )}
          {config?.files.enabled && (
            <ToggleSetting
              name={t('Dateien durchsuchen')}
              desc={t('Die KI darf deine Bibliothek „Dateien“ durchsuchen und lesen (Word, PDF, Excel, Text). Ändern oder löschen kann sie dort nichts. Im Eingabefeld unter „Werkzeuge“ je Frage umschaltbar.')}
              checked={ai.toolsFiles !== false}
              onChange={(toolsFiles) => set({ toolsFiles })}
            />
          )}
        </>
      )}
      {mcpShown && <McpPanel onReady={() => setMcpReady(true)} />}
      {/* After the MCP list (2.25.1, Prüfbericht P2-b): before, it moved down by the height of the servers. */}
      {(!mcpShown || mcpReady) && <ToolGrantsSection />}
    </div>
  );
}

/**
 * Live-Modus: voice, models and the conversation. Same words as the admin page and the sheet in the conversation
 * (2.18.1, L-50): "Schnelles Modell", "Ausführliches Modell", "Aus"; "Standard (…)" is the server's default.
 */
function LivePage({ config }: { config: AiClientConfig }) {
  const ai = useSettings((s) => s.settings.ai);
  const set = setAi;
  const chatModels = config.models.filter((m) => m.kind !== 'image').map((m) => [m.id, m.name] as [string, string]);
  /** "Standard (name)" for the admin's default of conversations, or what applies without one. */
  const liveDefault = (id: string, none: string) => {
    const name = config.models.find((m) => m.id === id)?.name;
    return name ? t('Standard ({name})', { name }) : t('Standard ({name})', { name: none });
  };
  // The server's fast model, if this user may use it (the server skips one it cannot use: "Standard (Aus)").
  const adminFast = !!config.live?.routerModel && config.models.some((m) => m.id === config.live!.routerModel);
  return (
    <div>
      {config.live && (
        <>
          <SettingsHeading>{t('Live-Modus')}</SettingsHeading>
          <LiveVoice voices={config.live.voices} value={ai.liveVoice} onChange={(liveVoice) => set({ liveVoice })} />
          <SelectSetting
            name={t('Ausführliches Modell')}
            desc={t('Beantwortet im Live-Modus schwere Fragen und Aufträge mit mehreren Schritten und springt ein, wenn das schnelle Modell eine Aktion nur ankündigt. Im Gespräch lässt es sich umstellen.')}
            value={ai.liveModel}
            options={[['', liveDefault(config.live.mainModel, t('Wie im Chat'))], ...chatModels]}
            onChange={(liveModel) => set({ liveModel })}
          />
          <SelectSetting
            name={t('Schnelles Modell')}
            desc={
              adminFast
                ? t('Entscheidet bei jeder Frage, wer antwortet, und beantwortet einfache Fragen sofort selbst. Ein kleines Modell ohne Nachdenken ist am schnellsten. „Standard“ übernimmt die Einstellung des Servers, „Aus“ schaltet es für dich ab.')
                : t('Entscheidet bei jeder Frage, wer antwortet, und beantwortet einfache Fragen sofort selbst. Ein kleines Modell ohne Nachdenken ist am schnellsten.')
            }
            value={ai.liveRouterModel}
            // Without a fast model on the server "Standard (Aus)" already is off: no second "Aus" (R-6).
            options={[['', liveDefault(config.live.routerModel, t('Aus'))], ...(adminFast || ai.liveRouterModel === 'off' ? [['off', t('Aus')] as [string, string]] : []), ...chatModels]}
            onChange={(liveRouterModel) => set({ liveRouterModel })}
          />
          {(ai.liveRouterModel || config.live.routerModel) !== (ai.liveModel || config.live.mainModel) && isPlanConnection(config.models.find((m) => m.id === (ai.liveRouterModel || config.live!.routerModel))?.provider) && <p className="setting-desc live-router-same">{t('Läuft über ein Abo und startet bei jeder Frage neu – zu langsam für das schnelle Modell, im Gespräch bleibt es aus. Empfohlen: ein kleines lokales Modell (Ollama), z. B. gemma4:e2b oder ministral-3:3b.')}</p>}
          <SegmentedSetting
            name={t('Wartezeit nach dem Sprechen')}
            desc={t('Wie lange du eine Pause machen kannst, bevor die KI antwortet. Lang, wenn sie dich mitten im Satz unterbricht.')}
            value={ai.liveEndPause}
            options={[
              { value: '', label: t('Standard ({name})', { name: t(config.live.endPause === 'short' ? 'Kurz' : config.live.endPause === 'long' ? 'Lang' : 'Normal') }) },
              { value: 'short', label: t('Kurz') },
              { value: 'normal', label: t('Normal') },
              { value: 'long', label: t('Lang') },
            ]}
            onChange={(liveEndPause) => set({ liveEndPause })}
          />
          <ToggleSetting name={t('Untertitel')} desc={t('Zeigt mitlaufend, was du gesagt hast und was die KI gerade spricht; zurückscrollen zum Nachlesen.')} checked={ai.liveCaptions} onChange={(liveCaptions) => set({ liveCaptions })} />
          {config.live.backchannels && <ToggleSetting name={t('Zuhör-Signale')} desc={t('Ein leises „Mhm“ in Pausen, wenn du länger sprichst.')} checked={ai.liveBackchannels} onChange={(liveBackchannels) => set({ liveBackchannels })} />}
          {config.live.prosody && <ToggleSetting name={t('Tonlage anzeigen')} desc={t('Zeigt in der Statuszeile, wie deine Stimme gerade klingt.')} checked={ai.liveTone} onChange={(liveTone) => set({ liveTone })} />}
          <SegmentedSetting
            name={t('Kamera')}
            value={ai.liveCamera}
            options={[
              { value: 'user', label: t('Vorne (Selfie)') },
              { value: 'environment', label: t('Hinten') },
            ]}
            onChange={(liveCamera) => set({ liveCamera })}
          />
        </>
      )}
    </div>
  );
}

/** Bilder: image model, format and whether chat models may create images. */
function ImagesPage({ config }: { config: AiClientConfig }) {
  const ai = useSettings((s) => s.settings.ai);
  const set = setAi;
  return (
    <div>
      {config.imageGen && (
        <>
          <SettingsHeading>{t('Bilder')}</SettingsHeading>
          <SelectSetting
            name={t('Bildmodell')}
            desc={t('Für das Werkzeug „Bilder“ und „Bild erzeugen …“ im Editor. Im Chat wählst du Bildmodelle oben wie jedes Modell.')}
            value={ai.imageModel}
            options={[['', t('Standard des Servers')], ...config.models.filter((m) => m.kind === 'image').map((m) => [m.id, m.name] as [string, string])]}
            onChange={(imageModel) => set({ imageModel })}
          />
          <SelectSetting
            name={t('Format neuer Bilder')}
            desc={t('Seitenverhältnis, wenn du im Eingabefeld nichts anderes wählst (das Modell nimmt das nächstliegende, das es kann).')}
            value={ai.imageAspect}
            options={[
              ['1:1', t('Quadrat (1:1)')],
              ['16:9', t('Querformat (16:9)')],
              ['3:2', t('Querformat (3:2)')],
              ['9:16', t('Hochformat (9:16)')],
              ['2:3', t('Hochformat (2:3)')],
            ]}
            onChange={(imageAspect) => set({ imageAspect })}
          />
          {config.imageGen.tool && (
            <ToggleSetting
              name={t('Chat-Modelle dürfen Bilder erzeugen')}
              desc={t('Das Werkzeug „Bilder“ für Chat-Modelle (auch Claude und ChatGPT). Im Eingabefeld unter „Werkzeuge“ je Frage umschaltbar.')}
              checked={ai.toolsImages}
              onChange={(toolsImages) => set({ toolsImages })}
            />
          )}
          {config.imageGen.dailyLimit > 0 && <p className="setting-desc">{t('Heute erzeugt: {used} von {limit} Bildern.', { used: config.imageGen.usedToday, limit: config.imageGen.dailyLimit })}</p>}
        </>
      )}
    </div>
  );
}

/** Tools the user allowed for good ("Immer erlauben" on an approval card), each withdrawable. */
/** "Always allow" of tools (in every chat), or – with `chatId` – those allowed in one chat (2.14.0). */
export function ToolGrantsSection({ chatId }: { chatId?: string }) {
  const [list, setList] = useState<AiToolGrantDTO[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => {
    setFailed(false);
    setList(null);
    (chatId ? api.aiChatToolGrants(chatId) : api.aiToolGrants()).then(setList).catch(() => setFailed(true));
  };
  useEffect(load, [chatId]);
  const revoke = async (g?: AiToolGrantDTO) => {
    // W-11: withdrawing all of them asks first.
    if (!g && !(await confirm({ title: t('Alle Freigaben zurücknehmen?'), message: t('Die Werkzeuge fragen dann wieder, bevor sie laufen.'), okLabel: t('Alle zurücknehmen'), danger: true }))) return;
    setBusy(true);
    try {
      await (chatId ? api.revokeAiChatToolGrant(chatId, g?.source, g?.tool) : api.revokeAiToolGrant(g?.source, g?.tool));
      setList((l) => (g ? (l ?? []).filter((x) => x !== g) : []));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsHeading>{chatId ? t('In diesem Chat erlaubt') : t('Freigaben für Werkzeuge')}</SettingsHeading>
      <p className="setting-desc">
        {chatId
          ? t('Werkzeuge, die du mit „In diesem Chat immer“ freigegeben hast, laufen in diesem Chat ohne Rückfrage.')
          : t('Werkzeuge, die du mit „In allen Chats immer“ freigegeben hast, laufen in jedem Chat ohne Rückfrage. Hier nimmst du das zurück.')}
      </p>
      {failed ? (
        <EmptyState
          compact
          title={t('Die Freigaben konnten nicht geladen werden.')}
          action={
            <button className="btn small" onClick={load}>
              {t('Erneut versuchen')}
            </button>
          }
        />
      ) : list === null ? (
        <Skeleton variant="rows" count={1} height={64} />
      ) : list.length === 0 ? (
        <EmptyState compact icon={<KeyRound size={20} />} title={chatId ? t('Keine Freigaben in diesem Chat.') : t('Keine dauerhaften Freigaben.')} />
      ) : (
        <>
          <ul className="ai-memory-list" aria-label={t('Dauerhafte Freigaben')}>
            {list.map((g) => (
              <li key={`${g.source}/${g.tool}`}>
                <div className="ai-memory-text">
                  <strong>{g.labelText ? t(g.labelText.text, g.labelText.vars) : g.tool}</strong> <span className="faint">· {toolSourceName(g)}</span>
                </div>
                <button className="icon-btn" disabled={busy} aria-label={t('Freigabe für {tool} zurücknehmen', { tool: g.labelText ? t(g.labelText.text, g.labelText.vars) : g.tool })} title={t('Zurücknehmen')} onClick={() => void revoke(g)}>
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
          <button className="btn small danger solid" disabled={busy} onClick={() => void revoke()}>
            {t('Alle zurücknehmen')}
          </button>
        </>
      )}
    </>
  );
}

/** Gedächtnis: switches and the list of what the AI knows about the user (editable). */
function MemorySection() {
  const ai = useSettings((s) => s.settings.ai);
  const [list, setList] = useState<AiMemoryDTO[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState('');
  /** Category of a new entry; '' = let the AI sort it in. */
  const [addTo, setAddTo] = useState<AiMemoryCategory | ''>('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [closed, setClosed] = useState<Set<AiMemoryCategory>>(() => new Set());
  const [sorting, setSorting] = useState(false);
  /** All categories (2.24: fixed and own); the dialog "Kategorie anlegen" while open. */
  const cats = useMemoryCategories((s) => s.list);
  const [creating, setCreating] = useState(false);
  const ownCount = cats.filter((c) => c.own).length;
  const load = () => {
    setFailed(false);
    return api
      .aiMemories()
      .then(setList)
      .catch((e) => {
        setFailed(true);
        toastError(e);
      });
  };
  useEffect(() => {
    void load();
    void loadMemoryCategories(true);
  }, []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adding.trim()) return;
    try {
      const m = await api.addAiMemory(adding.trim(), addTo ? { category: addTo } : {});
      setList((l) => [m, ...(l ?? [])]);
      setAdding('');
    } catch (err) {
      toastError(err);
    }
  };
  const save = async () => {
    if (!editing) return;
    const { id, text } = editing;
    setEditing(null);
    if (!text.trim()) return;
    try {
      const m = await api.updateAiMemory(id, { content: text.trim() });
      setList((l) => (l ?? []).map((x) => (x.id === id ? m : x)));
    } catch (err) {
      toastError(err);
    }
  };
  const move = async (m: AiMemoryDTO, patch: { category?: AiMemoryCategory; topic?: string }) => {
    try {
      const next = await api.updateAiMemory(m.id, patch);
      setList((l) => (l ?? []).map((x) => (x.id === m.id ? next : x)));
      if (patch.category) setClosed((c) => new Set([...c].filter((k) => k !== patch.category)));
    } catch (err) {
      toastError(err);
    }
  };
  const moveMenu = (e: React.MouseEvent, m: AiMemoryDTO) =>
    openMenu(e, [
      ...cats.map((c) => ({ label: memoryCategoryLabel(c.key, cats), checked: c.key === m.category, onClick: () => void move(m, { category: c.key }) })),
      'separator',
      {
        label: t('Thema ändern …'),
        icon: <Tag size={14} />,
        onClick: async () => {
          const topic = await prompt({ title: t('Thema'), label: t('z. B. Vault Server, Familie, Essen (leer: ohne Thema)'), value: m.topic, okLabel: t('Speichern'), maxLength: AI_MEMORY_TOPIC_MAX, allowEmpty: true });
          if (topic !== null && topic !== undefined) await move(m, { topic: topic.trim() });
        },
      },
    ]);
  const sortIn = async () => {
    setSorting(true);
    try {
      const r = await api.sortAiMemories();
      setList(r.memories);
      toast(r.merged ? t('Eingeordnet: {n} Einträge verschoben, {m} doppelte zusammengeführt.', { n: r.sorted, m: r.merged }) : t('Eingeordnet: {n} Einträge verschoben.', { n: r.sorted }));
    } catch (err) {
      toastError(err);
    } finally {
      setSorting(false);
    }
  };
  const renameCategory = async (c: AiMemoryCategoryDTO) => {
    const name = await prompt({
      title: t('Kategorie umbenennen'),
      label: t('Name'),
      value: c.name,
      okLabel: t('Umbenennen'),
      maxLength: AI_MEMORY_CATEGORY_NAME_MAX,
      validate: (v) => (cats.some((x) => x.key !== c.key && x.name.toLocaleLowerCase() === v.toLocaleLowerCase()) ? t('Die Kategorie gibt es schon.') : null),
    });
    if (!name?.trim() || name.trim() === c.name) return;
    try {
      const next = await api.updateAiMemoryCategory(c.id!, { name: name.trim() });
      setMemoryCategories(cats.map((x) => (x.key === c.key ? next : x)));
    } catch (err) {
      toastError(err);
    }
  };
  const describeCategory = async (c: AiMemoryCategoryDTO) => {
    const description = await prompt({
      title: t('Beschreibung'),
      label: t('Hilft der KI beim Einsortieren: Neue Einträge zu diesen Themen landen hier.'),
      value: c.description,
      okLabel: t('Speichern'),
      multiline: true,
      allowEmpty: true,
      maxLength: AI_MEMORY_CATEGORY_DESC_MAX,
    });
    if (description === null || description === undefined) return;
    try {
      const next = await api.updateAiMemoryCategory(c.id!, { description: description.trim() });
      setMemoryCategories(cats.map((x) => (x.key === c.key ? next : x)));
    } catch (err) {
      toastError(err);
    }
  };
  const deleteCategory = async (c: AiMemoryCategoryDTO) => {
    const n = (list ?? []).filter((m) => m.category === c.key).length;
    const ok = await confirm({
      title: t('Kategorie „{name}“ löschen?', { name: c.name }),
      message: n
        ? tn(n, 'Der Eintrag bleibt erhalten und wandert nach „Sonstiges“. Mit „Einsortieren“ kann die KI ihn danach neu einordnen.', 'Die {n} Einträge bleiben erhalten und wandern nach „Sonstiges“. Mit „Einsortieren“ kann die KI sie danach neu verteilen.')
        : t('Die Kategorie ist leer.'),
      okLabel: t('Löschen'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteAiMemoryCategory(c.id!);
      setMemoryCategories(cats.filter((x) => x.key !== c.key));
      setList((l) => (l ?? []).map((m) => (m.category === c.key ? { ...m, category: 'sonstiges' } : m)));
    } catch (err) {
      toastError(err);
    }
  };
  const categoryMenu = (e: React.MouseEvent, c: AiMemoryCategoryDTO) =>
    openMenu(e, [
      { label: t('Umbenennen …'), icon: <Pencil size={14} />, onClick: () => void renameCategory(c) },
      { label: t('Beschreibung …'), icon: <Tag size={14} />, onClick: () => void describeCategory(c) },
      'separator',
      { label: t('Löschen …'), icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteCategory(c) },
    ]);
  const remove = async (id: string) => {
    try {
      await api.deleteAiMemory(id);
      setList((l) => (l ?? []).filter((x) => x.id !== id));
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <>
      <SettingsHeading>{t('Gedächtnis')}</SettingsHeading>
      <ToggleSetting
        name={t('Gedächtnis verwenden')}
        desc={t('Die KI berücksichtigt in jedem Chat, was sie über dich weiß. Temporäre Chats nutzen es nie.')}
        checked={ai.memory}
        onChange={(memory) => updateSettings({ ai: { memory } })}
      />
      <ToggleSetting
        name={t('Automatisch dazulernen')}
        desc={t('Erzählst du etwas über dich, merkt sich die KI dauerhafte Fakten (Name, Vorlieben, Projekte). Reine Fragen wie „Was ist …?“ landen nicht im Gedächtnis. Du siehst unter der Antwort, was gespeichert wurde. Mit „Merk dir …“ geht es auch ohne diese Einstellung.')}
        checked={ai.memoryAuto}
        disabled={!ai.memory}
        onChange={(memoryAuto) => updateSettings({ ai: { memoryAuto } })}
      />
      <div className="ai-memory">
        <form className="ai-memory-add" onSubmit={add}>
          <input className="input" value={adding} maxLength={1000} placeholder={t('z. B. Ich arbeite als Lehrerin in Köln.')} aria-label={t('Neuer Eintrag')} onChange={(e) => setAdding(e.target.value)} />
          <select className="input ai-memory-cat" value={addTo} aria-label={t('Kategorie')} onChange={(e) => setAddTo(e.target.value as AiMemoryCategory | '')}>
            <option value="">{t('Automatisch einordnen')}</option>
            {cats.map((c) => (
              <option key={c.key} value={c.key}>
                {memoryCategoryLabel(c.key, cats)}
              </option>
            ))}
          </select>
          <button className="btn" type="submit" disabled={!adding.trim() || (list?.length ?? 0) >= AI_MEMORY_MAX}>
            <Plus size={14} /> {t('Hinzufügen')}
          </button>
        </form>
        {list === null ? (
          failed ? (
            <EmptyState
              compact
              title={t('Das Gedächtnis konnte nicht geladen werden.')}
              action={
                <button className="btn small" onClick={() => void load()}>
                  {t('Erneut versuchen')}
                </button>
              }
            />
          ) : (
            <Skeleton variant="rows" count={3} height={48} />
          )
        ) : (
          <div className="ai-memory-groups" role="group" aria-label={t('Einträge im Gedächtnis')}>
            <div className="ai-memory-tools">
              <span className="faint">{tn(list.length, '1 Eintrag', '{n} Einträge')}</span>
              <span className="ai-memory-tools-btns">
                <button
                  className="btn small"
                  disabled={ownCount >= AI_MEMORY_OWN_CATEGORY_MAX}
                  title={ownCount >= AI_MEMORY_OWN_CATEGORY_MAX ? t('Höchstens {n} eigene Kategorien', { n: AI_MEMORY_OWN_CATEGORY_MAX }) : t('Eine eigene Kategorie, z. B. „Aquaristik“ oder „Laufen“')}
                  onClick={() => setCreating(true)}
                >
                  <FolderPlus size={14} /> {t('Kategorie anlegen')}
                </button>
                {list.length > 0 && (
                  <button className="btn small" disabled={sorting} title={t('Die KI ordnet alle Einträge Kategorien und Themen zu und führt doppelte zusammen.')} onClick={() => void sortIn()}>
                    {sorting ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {sorting ? t('Ordnet ein …') : t('Einsortieren')}
                  </button>
                )}
              </span>
            </div>
            {list.length === 0 && !ownCount && <EmptyState compact icon={<Brain size={20} />} title={t('Die KI weiß noch nichts über dich.')} hint={t('Schreib oben etwas dazu, oder sag im Chat „Merk dir …“.')} />}
            {cats.map((cat) => {
              const c = cat.key;
              // Entries of a category not in the list (deleted meanwhile) count as "Sonstiges", like on the server.
              const items = list
                .filter((m) => m.category === c || (c === 'sonstiges' && !cats.some((x) => x.key === m.category)))
                .sort((a, b) => a.topic.localeCompare(b.topic) || b.updatedAt.localeCompare(a.updatedAt));
              // Own categories show while empty (just made, entries moved away); fixed ones only with entries.
              if (!items.length && !cat.own) return null;
              const open = !closed.has(c);
              const name = memoryCategoryLabel(c, cats);
              return (
                <section key={c} className={`ai-memory-group${cat.own ? ' is-own' : ''}`} data-category={c}>
                  <div className="ai-memory-group-bar">
                    <button
                      type="button"
                      className="ai-memory-group-head"
                      aria-expanded={open}
                      onClick={() => setClosed((x) => (open ? new Set([...x, c]) : new Set([...x].filter((k) => k !== c))))}
                    >
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span>{name}</span>
                      <span className="faint">{items.length}</span>
                      {cat.description && (
                        <span className="ai-memory-group-desc" title={cat.description}>
                          {cat.description}
                        </span>
                      )}
                    </button>
                    {cat.own && (
                      <button
                        type="button"
                        className="icon-btn small ai-memory-group-more"
                        title={t('Kategorie „{name}“', { name })}
                        aria-label={t('Kategorie „{name}“ bearbeiten', { name })}
                        aria-haspopup="menu"
                        onClick={(e) => categoryMenu(e, cat)}
                      >
                        <MoreHorizontal size={15} />
                      </button>
                    )}
                  </div>
                  {open && items.length > 0 && (
                    <ul className="ai-memory-list">
                      {items.map((m) => (
                        <li key={m.id}>
                          {editing?.id === m.id ? (
                            <form
                              className="ai-memory-edit"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void save();
                              }}
                            >
                              <input
                                className="input"
                                autoFocus
                                value={editing.text}
                                maxLength={1000}
                                aria-label={t('Eintrag bearbeiten')}
                                onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setEditing(null);
                                  }
                                }}
                              />
                              <button className="icon-btn" type="submit" aria-label={t('Speichern')}>
                                <Check size={15} />
                              </button>
                              <button className="icon-btn" type="button" aria-label={t('Abbrechen')} onClick={() => setEditing(null)}>
                                <X size={15} />
                              </button>
                            </form>
                          ) : (
                            <>
                              <div className="ai-memory-text">
                                {m.topic && <span className="ai-memory-topic">{m.topic}</span>}
                                {m.content}
                                {m.source === 'auto' && <span className="badge">{t('gelernt')}</span>}
                              </div>
                              <button className="icon-btn" aria-label={t('Eintrag verschieben')} title={t('Verschieben')} onClick={(e) => moveMenu(e, m)}>
                                <FolderInput size={14} />
                              </button>
                              <button className="icon-btn" aria-label={t('Eintrag bearbeiten')} title={t('Bearbeiten')} onClick={() => setEditing({ id: m.id, text: m.content })}>
                                <Pencil size={14} />
                              </button>
                              <button className="icon-btn" aria-label={t('Eintrag löschen')} title={t('Löschen')} onClick={() => void remove(m.id)}>
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
        {(list?.length ?? 0) > 0 && (
          <button
            className="btn small danger solid ai-memory-clear"
            onClick={async () => {
              if (!(await confirm({ title: t('Gedächtnis leeren?'), message: t('Alle {n} Einträge werden gelöscht.', { n: list!.length }), okLabel: t('Alles löschen'), danger: true }))) return;
              try {
                await api.clearAiMemories();
                setList([]);
              } catch (err) {
                toastError(err);
              }
            }}
          >
            <Trash2 size={14} /> {t('Alles löschen')}
          </button>
        )}
      </div>
      {creating && (
        <NewMemoryCategory
          cats={cats}
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setMemoryCategories([...cats.filter((x) => x.key !== 'sonstiges'), c, ...cats.filter((x) => x.key === 'sonstiges')]);
            setCreating(false);
          }}
        />
      )}
    </>
  );
}

/** "Kategorie anlegen" (2.24): name and an optional description that tells the AI what belongs there. */
function NewMemoryCategory({ cats, onClose, onCreated }: { cats: AiMemoryCategoryDTO[]; onClose: () => void; onCreated: (c: AiMemoryCategoryDTO) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const taken = cats.some((c) => c.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase() || memoryCategoryLabel(c.key, cats).toLocaleLowerCase() === name.trim().toLocaleLowerCase());
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || taken || busy) return;
    setBusy(true);
    try {
      onCreated(await api.addAiMemoryCategory({ name: name.trim(), description: description.trim() }));
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('Kategorie anlegen')}
      onClose={onClose}
      dirty={!!(name.trim() || description.trim())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button type="submit" form="ai-memory-cat-form" className="btn primary" disabled={!name.trim() || taken || busy}>
            {t('Anlegen')}
          </button>
        </>
      }
    >
      <form id="ai-memory-cat-form" className="modal-body" onSubmit={submit}>
        <div className="field">
          <label htmlFor="ai-memory-cat-name">{t('Name')}</label>
          <input id="ai-memory-cat-name" className="input" autoFocus value={name} maxLength={AI_MEMORY_CATEGORY_NAME_MAX} placeholder={t('z. B. Aquaristik, Laufen')} aria-invalid={taken || undefined} onChange={(e) => setName(e.target.value)} />
          {taken && <span className="hint warn">{t('Die Kategorie gibt es schon.')}</span>}
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="ai-memory-cat-desc">
            {t('Beschreibung')} <span className="label-name faint">{t('(optional)')}</span>
          </label>
          <textarea id="ai-memory-cat-desc" className="input ai-memory-cat-desc" rows={2} value={description} maxLength={AI_MEMORY_CATEGORY_DESC_MAX} placeholder={t('z. B. Becken, Fische, Pflanzen, Wasserwerte')} onChange={(e) => setDescription(e.target.value)} />
          <span className="hint">{t('Hilft der KI beim Einsortieren: Neue Einträge zu diesen Themen landen hier.')}</span>
        </div>
      </form>
    </Modal>
  );
}

/** Voice names as shown (Qwen3-TTS names its voices in lower case: "vivian" → "Vivian"). */
export const voiceLabel = (v: string) => (/^[a-z]/.test(v) ? v.replace(/(^|_)([a-z])/g, (_, sep: string, c: string) => (sep ? ' ' : '') + c.toUpperCase()) : v);

/** The voice of the live mode, with a sample to listen to. */
function LiveVoice({ voices, value, onChange }: { voices: string[]; value: string; onChange: (voice: string) => void }) {
  const [playing, setPlaying] = useState(false);
  const voice = voices.includes(value) ? value : (voices[0] ?? '');
  const listen = async () => {
    setPlaying(true);
    try {
      const url = URL.createObjectURL(await api.aiLivePreview(voice));
      const audio = new Audio(url);
      // The button comes back however the sample ends (2.25.1): "ended" did not come in the full run and the button
      // stayed on "Spricht …" – also after a pause (another tab, the system) and at the latest a moment after its length.
      let safety: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(safety);
        audio.onended = audio.onerror = audio.onpause = null;
        URL.revokeObjectURL(url);
        setPlaying(false);
      };
      audio.onended = audio.onerror = audio.onpause = done;
      await audio.play();
      const seconds = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 15;
      safety = setTimeout(done, (seconds + 3) * 1000);
    } catch (e) {
      toastError(e);
      setPlaying(false);
    }
  };
  return (
    <SettingItem name={t('Stimme')} desc={t('So spricht die KI im Live-Modus.')}>
      {voices.length > 1 && (
        <select className="input small" value={voice} aria-label={t('Stimme')} onChange={(e) => onChange(e.target.value)}>
          {voices.map((v) => (
            <option key={v} value={v}>
              {voiceLabel(v)}
            </option>
          ))}
        </select>
      )}
      <button type="button" className="btn" disabled={playing} onClick={() => void listen()}>
        <Volume2 size={14} /> {playing ? t('Spricht …') : t('Probehören')}
      </button>
    </SettingItem>
  );
}
