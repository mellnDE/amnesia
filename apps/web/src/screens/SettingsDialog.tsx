import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AudioLines, BarChart3, ChevronDown, ChevronUp, Bell, Bot, Brain, Brush, Code2, Download, Image as ImageIcon, Keyboard, Languages, LayoutDashboard, MessageSquare, MessagesSquare, Monitor, Moon, Orbit, Palette, PenLine, Plus, RotateCcw, ScanSearch, Search, ShieldCheck, Sun, Trash2, Wrench } from 'lucide-react';
import { baseThemeOf, CORNER_RADIUS_PRESETS, GALAXY_SHAPES, locale, pickLanguage, t, type AppTheme, type CssSkin, type NavTarget, type UserSettingsPatch } from '@vault/shared';
import { themeGraphHint, themeName, themeOptions } from '../lib/themes';
import { ProfileTransferSection } from './settings/ProfileTransferDialogs';
import { browserTimeZone } from '../lib/time';
import { EmptyState, Modal, confirm, prompt } from '../components/ui';
import { CssEditor } from '../components/CssEditor';
import { AccentPicker } from '../components/AccentPicker';
import { confirmDiscard, NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, SettingsLayout, TextSetting, Toggle, ToggleSetting, useAnyUnsaved, type SettingsSection } from '../components/settings-ui';
import { flushSettings, syncOwnTheme, updateSettings, useSettings } from '../lib/settings';
import { useApp } from '../lib/store';
import { galaxyShapeLabel } from '../lib/galaxy-prefs';
import { acceptsRecorded, BARE_HOTKEYS, blockedByBrowser, cancelsRecording, effectiveHotkey, eventToSpec, hotkeyLabelNow, hotkeyScopesClash, normalizeSpec, setRecordingHotkey } from '../lib/hotkeys';
import { formatShortcut, isMac } from '../lib/util';
import { commandCatalog } from '../lib/command-catalog';
import { HomeSection } from './overview/WidgetSettings';
import { NotificationsSection } from './NotificationSettings';
import { refreshInfo, useAiAvailable } from '../lib/ai';
import { arrangeModules, moveModule, useModuleDefs } from '../modules/registry';
import { SETTINGS_SLOTS } from '../modules/slots';
import { useModuleList } from '../modules/store';

/**
 * Personal settings ("Einstellungen"): interface options that follow the user to every device.
 * Account matters (name, password, devices, archive) stay in the account dialog.
 */
const SECTIONS: SettingsSection[] = [
  { id: 'appearance', get label() {
    return t('Darstellung');
  }, icon: <Palette size={15} /> },
  { id: 'css', get label() {
    return t('CSS-Skins');
  }, icon: <Brush size={15} /> },
  { id: 'editor', get label() {
    return t('Editor');
  }, icon: <PenLine size={15} /> },
  { id: 'home', get label() {
    return t('Startseite');
  }, icon: <LayoutDashboard size={15} /> },
  // The id stays "spotlight" (links from the start page settings open it).
  { id: 'spotlight', get label() {
    return t('Suche');
  }, icon: <ScanSearch size={15} /> },
  { id: 'galaxy', get label() {
    return t('Graph-Ansicht');
  }, icon: <Orbit size={15} /> },
  { id: 'wordStats', get label() {
    return t('Wortstatistik');
  }, icon: <BarChart3 size={15} /> },
  { id: 'notifications', get label() {
    return t('Benachrichtigungen');
  }, icon: <Bell size={15} /> },
  { id: 'hotkeys', get label() {
    return t('Tastenkürzel');
  }, icon: <Keyboard size={15} /> },
  { id: 'locale', get label() {
    return t('Sprache & Region');
  }, icon: <Languages size={15} /> },
  { id: 'transfer', get label() {
    return t('Profil & Backup');
  }, icon: <Download size={15} /> },
];

export function SettingsDialog() {
  const section = useApp((s) => s.settingsSection);
  const open = useApp((s) => s.openSettings);
  const isOpen = section !== null;
  // Ask AI may have been set up since the app started: its section follows the server.
  useEffect(() => {
    if (isOpen) {
      void refreshInfo();
      void syncOwnTheme();
    }
  }, [isOpen]);
  // 2.36 A3: module pages (Ask AI and its sub-pages) come from the register's settings slots, in fixed order.
  const slots = SETTINGS_SLOTS.map((slot) => ({ slot, state: slot.useSlot(isOpen) }));
  // An unsaved CSS skin draft: closing or switching the section asks first (W-19).
  const dirty = useAnyUnsaved();
  if (section === null) return null;
  const close = () => {
    void flushSettings();
    useApp.setState({ settingsSection: null });
  };
  // A module's own id (e.g. "ai", links from the chat) opens its first sub-page.
  const active = slots.reduce((id, { state }) => state.aliases?.[id] ?? id, section);
  const sections = SECTIONS.flatMap((x) => [x, ...slots.filter(({ slot }) => slot.after === x.id).flatMap(({ state }) => state.sections)]);
  return (
    <Modal
      title={t('Einstellungen')}
      onClose={close}
      size="xl"
      className="settings-modal"
      dirty={dirty}
      footer={
        <button className="btn primary" onClick={async () => (await confirmDiscard(dirty)) && close()}>
          {t('Fertig')}
        </button>
      }
    >
      <SettingsLayout sections={sections} active={active} onSelect={async (id) => (await confirmDiscard(dirty)) && open(id)}>
        {active === 'appearance' && <AppearanceSection />}
        {active === 'css' && <CssSection />}
        {active === 'editor' && <EditorSection />}
        {active === 'home' && (
          <>
            <StartPageSetting />
            <ModulePillSetting />
            <HomeSection />
          </>
        )}
        {active === 'spotlight' && <SearchSection />}
        {slots.map(({ slot, state }) => (
          <Fragment key={slot.moduleId}>{state.render(active)}</Fragment>
        ))}
        {active === 'galaxy' && <GalaxySection />}
        {active === 'wordStats' && <WordStatsSection />}
        {active === 'notifications' && <NotificationsSection />}
        {active === 'hotkeys' && <HotkeysSection />}
        {active === 'locale' && <LocaleSection />}
        {active === 'transfer' && <ProfileTransferSection />}
      </SettingsLayout>
    </Modal>
  );
}

/** Local first (stored at once, sent to the server shortly after), so it cannot fail here: always `true` (W-4). */
const set = (patch: UserSettingsPatch): true => {
  updateSettings(patch);
  return true;
};
/** The current skins (not the ones of the last render: a save may follow a toggle within the same frame). */
const settingsSkins = () => useSettings.getState().settings.css.skins;

/* ---------------- Darstellung ---------------- */

const FONT_SUGGESTIONS = ['Inter', 'Roboto', 'Open Sans', 'Source Sans 3', 'Georgia', 'Iowan Old Style', 'Charter', 'Literata', 'Merriweather', 'Atkinson Hyperlegible', 'iA Writer Quattro S', 'JetBrains Mono', 'Fira Code', 'SF Mono', 'Menlo', 'Consolas'];

function AppearanceSection() {
  const a = useSettings((s) => s.settings.appearance);
  const ownTheme = useSettings((s) => s.ownTheme);
  const info = useApp((s) => s.info);
  const serverThemeLabel = themeName(baseThemeOf(info?.defaultAppTheme));
  return (
    <div>
      <SettingsHeading>{t('Darstellung')}</SettingsHeading>
      <SegmentedSetting
        name={t('Farbschema')}
        desc={t('„System“ folgt der Einstellung deines Geräts.')}
        value={a.theme}
        options={[
          { value: 'system', label: t('System'), icon: <Monitor size={14} /> },
          { value: 'light', label: t('Hell'), icon: <Sun size={14} /> },
          { value: 'dark', label: t('Dunkel'), icon: <Moon size={14} /> },
        ]}
        onChange={(theme) => set({ appearance: { theme } })}
      />
      <SegmentedSetting
        name={t('Theme-Stil')}
        desc={t('Space (Sterne), Honig (Honigwaben), Laub (Wissensbaum), Classic (minimalistisch wie Obsidian), Frutiger Aero (Himmel, Glas und Blasen) oder Kanäle (Vaults als Kacheln eines Kanalmenüs).')}
        value={!ownTheme.appTheme ? 'server' : a.appTheme === 'custom' ? 'space' : a.appTheme}
        options={[{ value: 'server', label: t('Wie der Server ({name})', { name: serverThemeLabel }) }, ...themeOptions()]}
        onChange={(appTheme) => set({ appearance: { appTheme: appTheme as 'server' | AppTheme } })}
      />
      {/* Only the Aero theme itself has the glass (a custom theme on an Aero base uses its own palette, P4-10). */}
      {(ownTheme.appTheme ? a.appTheme : info?.defaultAppTheme) === 'aero' && (
        <SegmentedSetting
          name={t('Glas')}
          desc={t('Wie stark die Flächen in Frutiger Aero durchscheinen. Im Leistungsmodus ist das Glas immer fest.')}
          value={a.aeroGlass}
          options={[
            { value: 'soft', label: t('Dezent') },
            { value: 'strong', label: t('Kräftig') },
          ]}
          onChange={(aeroGlass) => set({ appearance: { aeroGlass } })}
        />
      )}
      <SettingItem name={t('Ecken-Radius')} desc={`${a.cornerRadius} px`}>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <input
            type="range"
            min={0}
            max={24}
            step={1}
            value={a.cornerRadius}
            aria-label={t('Ecken-Radius')}
            onChange={(e) => set({ appearance: { cornerRadius: Number(e.target.value) } })}
          />
          {Object.entries(CORNER_RADIUS_PRESETS).map(([k, px]) => (
            <button
              key={k}
              type="button"
              className={`btn small ${a.cornerRadius === px ? 'primary' : 'ghost'}`}
              onClick={() => set({ appearance: { cornerRadius: px } })}
            >
              {px}px
            </button>
          ))}
        </div>
      </SettingItem>
      <SettingItem name={t('Akzentfarbe')} desc={t('Für Links, Schaltflächen, Markierungen und den Cursor.')}>
        <AccentPicker value={a.accent} onChange={(accent) => set({ appearance: { accent } })} />
      </SettingItem>
      <SettingsHeading>{t('Schrift')}</SettingsHeading>
      <datalist id="font-suggestions">
        {FONT_SUGGESTIONS.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <TextSetting name={t('Schrift der Oberfläche')} desc={t('Name einer installierten Schrift; leer = Systemschrift.')} value={a.fontUi} placeholder={t('Systemschrift')} list="font-suggestions" onChange={(fontUi) => set({ appearance: { fontUi } })} />
      <TextSetting name={t('Schrift für Text')} desc={t('Für Notizen im Editor und in der Leseansicht.')} value={a.fontText} placeholder={t('wie Oberfläche')} list="font-suggestions" onChange={(fontText) => set({ appearance: { fontText } })} />
      <TextSetting name={t('Schrift für Code')} value={a.fontMono} placeholder={t('Monospace')} list="font-suggestions" onChange={(fontMono) => set({ appearance: { fontMono } })} />
      <SettingItem name={t('Schriftgröße für Text')} desc={`${a.textSize} px`}>
        <input type="range" min={12} max={28} step={1} value={a.textSize} aria-label={t('Schriftgröße für Text')} onChange={(e) => set({ appearance: { textSize: Number(e.target.value) } })} />
      </SettingItem>
      <SegmentedSetting
        name={t('Größe der Oberfläche')}
        value={a.uiScale}
        options={[
          { value: 'compact', label: t('Kompakt') },
          { value: 'normal', label: t('Normal') },
          { value: 'large', label: t('Groß') },
        ]}
        onChange={(uiScale) => set({ appearance: { uiScale } })}
      />
      <SettingsHeading>{t('Layout')}</SettingsHeading>
      <ToggleSetting name={t('Lesbare Zeilenlänge')} desc={t('Begrenzt die Breite des Textes, statt das ganze Fenster zu nutzen.')} checked={a.readableLineLength} onChange={(readableLineLength) => set({ appearance: { readableLineLength } })} />
      {a.readableLineLength && <NumberSetting name={t('Maximale Zeilenbreite')} value={a.lineWidth} min={480} max={1600} step={20} unit="px" onChange={(lineWidth) => set({ appearance: { lineWidth } })} />}
      <ToggleSetting name={t('Titel über der Notiz anzeigen')} desc={t('Großer, klickbarer Titel über dem Text (zum Umbenennen).')} checked={a.inlineTitle} onChange={(inlineTitle) => set({ appearance: { inlineTitle } })} />
      <ToggleSetting name={t('Seitenleiste mit Werkzeugen (Ribbon)')} desc={t('Die schmale Symbolleiste links im Vault (Desktop).')} checked={a.showRibbon} onChange={(showRibbon) => set({ appearance: { showRibbon } })} />
      <ToggleSetting
        name={t('App-Leiste auch in Vault, Ask AI und Kurs')}
        desc={t('Zeigt die obere Leiste (Spaces, Suche, Graph, Glocke, Konto) auch dort. Kostet etwas Höhe.')}
        checked={a.showShellInWorkspace}
        onChange={(showShellInWorkspace) => set({ appearance: { showShellInWorkspace } })}
      />
      <SegmentedSetting
        name={t('Spaces in der Leiste')}
        desc={t('Beim Symbol steht der Name im Tooltip. Das Symbol wählst du per Rechtsklick auf den Space → „Bearbeiten …“.')}
        value={a.spaceTabs}
        options={[
          { value: 'name', label: t('Name') },
          { value: 'icon', label: t('Symbol') },
          { value: 'both', label: t('Beides') },
        ]}
        onChange={(spaceTabs) => set({ appearance: { spaceTabs } })}
      />
      <ToggleSetting name={t('Animationen reduzieren')} checked={a.reduceMotion} onChange={(reduceMotion) => set({ appearance: { reduceMotion } })} />
    </div>
  );
}

/* ---------------- CSS-Skins ---------------- */

function CssSection() {
  const css = useSettings((s) => s.settings.css);
  const [editing, setEditing] = useState<string | null>(null);
  const unsaved = useAnyUnsaved();
  const save = (skins: CssSkin[]) => set({ css: { skins } });
  return (
    <div>
      <SettingsHeading>{t('Eigene CSS-Skins')}</SettingsHeading>
      <p className="hint">
        {t('Eigenes CSS, das nur für dich gilt – auf allen Geräten. Nutze die CSS-Variablen der App, z. B.')} <code>{t('--accent')}</code>, <code>{t('--bg')}</code>, <code>{t('--text')}</code>, <code>{t('--font-text')}</code>.
      </p>
      {css.skins.length === 0 && <EmptyState compact icon={<Brush size={20} />} title={t('Noch keine Skins.')} hint={t('Mit „Skin anlegen“ legst du eigenes CSS an, das nur für dich gilt.')} />}
      {css.skins.map((k) => (
        <div key={k.id}>
          <div className="skin-row">
            <span className="skin-name">{k.name}</span>
            <Toggle label={t('Skin {name} aktiv', { name: k.name })} checked={k.enabled} onChange={(enabled) => save(css.skins.map((x) => (x.id === k.id ? { ...x, enabled } : x)))} />
            <button className="btn small ghost" aria-expanded={editing === k.id} onClick={async () => (await confirmDiscard(unsaved)) && setEditing(editing === k.id ? null : k.id)}>
              {editing === k.id ? t('Schließen') : t('Bearbeiten')}
            </button>
            <button
              className="icon-btn small"
              aria-label={t('Skin {name} umbenennen', { name: k.name })}
              title={t('Umbenennen')}
              onClick={async () => {
                const name = await prompt({ title: t('Skin umbenennen'), label: t('Name'), value: k.name, okLabel: t('Umbenennen') });
                if (name?.trim()) save(css.skins.map((x) => (x.id === k.id ? { ...x, name: name.trim().slice(0, 60) } : x)));
              }}
            >
              <PenLine size={14} />
            </button>
            <button
              className="icon-btn small"
              aria-label={t('Skin {name} löschen', { name: k.name })}
              onClick={async () => {
                if (await confirm({ title: t('Skin löschen?'), message: t('„{name}“ wird entfernt.', { name: k.name }), okLabel: t('Löschen'), danger: true })) save(css.skins.filter((x) => x.id !== k.id));
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
          {editing === k.id && (
            <CssEditor
              label={t('CSS von {name}', { name: k.name })}
              value={k.css}
              onSave={(code) => save(settingsSkins().map((x) => (x.id === k.id ? { ...x, css: code } : x)))}
            />
          )}
        </div>
      ))}
      <button
        className="btn small list-add-btn"
        disabled={css.skins.length >= 20}
        onClick={async () => {
          const name = await prompt({ title: t('Neuer CSS-Skin'), label: t('Name'), okLabel: t('Anlegen'), placeholder: t('z. B. Serifen') });
          if (!name?.trim()) return;
          const skin: CssSkin = { id: Math.random().toString(36).slice(2, 10), name: name.trim().slice(0, 60), css: ':root {\n  /* --accent: #2563eb; */\n}\n', enabled: true };
          if (!(await confirmDiscard(unsaved))) return;
          save([...css.skins, skin]);
          setEditing(skin.id);
        }}
      >
        <Plus size={14} /> {t('Skin anlegen')}
      </button>
      <SettingsHeading>{t('Vault-Snippets')}</SettingsHeading>
      <ToggleSetting
        name={t('CSS-Snippets der Vaults verwenden')}
        desc={t('Besitzer können für ihren Vault CSS hinterlegen (Vault-Einstellungen → CSS-Snippets). Deine eigenen Skins haben Vorrang.')}
        checked={css.vaultSnippets}
        onChange={(vaultSnippets) => set({ css: { vaultSnippets } })}
      />
    </div>
  );
}

/* ---------------- Editor ---------------- */

export function EditorSection() {
  const e = useSettings((s) => s.settings.editor);
  const confirmDelete = useSettings((s) => s.settings.files.confirmDelete);
  const ed = (patch: UserSettingsPatch['editor']) => set({ editor: patch });
  return (
    <div>
      <SettingsHeading>{t('Ansicht')}</SettingsHeading>
      <SegmentedSetting
        name={t('Standardansicht für Notizen')}
        desc={t('Gilt beim Öffnen; Vaults mit „Notizen standardmäßig im Lesemodus“ öffnen immer zum Lesen.')}
        value={e.defaultView}
        options={[
          { value: 'edit', label: t('Bearbeiten') },
          { value: 'read', label: t('Leseansicht') },
        ]}
        onChange={(defaultView) => ed({ defaultView })}
      />
      <SegmentedSetting
        name={t('Bearbeitungsmodus')}
        desc={t('Live-Vorschau zeigt Formatierungen, Links, Tabellen und Bilder schon beim Schreiben; Quelltext zeigt reines Markdown.')}
        value={e.mode}
        options={[
          { value: 'live', label: t('Live-Vorschau') },
          { value: 'source', label: t('Quelltext') },
        ]}
        onChange={(mode) => ed({ mode })}
      />
      <SegmentedSetting
        name={t('Eigenschaften im Dokument')}
        value={e.properties}
        options={[
          { value: 'visible', label: t('Sichtbar') },
          { value: 'hidden', label: t('Ausgeblendet') },
          { value: 'source', label: t('Quelltext (YAML)') },
        ]}
        onChange={(properties) => ed({ properties })}
      />
      <ToggleSetting name={t('Zeilennummern')} checked={e.lineNumbers} onChange={(lineNumbers) => ed({ lineNumbers })} />
      <ToggleSetting name={t('Überschriften und Einrückungen falten')} desc={t('Pfeile am Rand zum Ein- und Ausklappen.')} checked={e.folding} onChange={(folding) => ed({ folding })} />
      <ToggleSetting name={t('Aktive Zeile hervorheben')} checked={e.activeLine} onChange={(activeLine) => ed({ activeLine })} />
      <ToggleSetting name={t('Auswahl-Leiste')} desc={t('Formatierung und Hervorhebungen über markiertem Text.')} checked={e.selectionToolbar} onChange={(selectionToolbar) => ed({ selectionToolbar })} />
      <ToggleSetting name={t('Ask AI für markierten Text')} desc={t('Übersetzen, umformulieren, korrigieren und fragen – in der Auswahl-Leiste und im Kontextmenü (wenn Ask AI eingerichtet ist).')} checked={e.aiActions} onChange={(aiActions) => ed({ aiActions })} />
      {/* Like Obsidian's core plugin "Page preview" (2.19). */}
      <ToggleSetting name={t('Seitenvorschau')} desc={t('Zeigt die verlinkte Notiz beim Überfahren eines Links – im Editor mit gedrückter Strg-/⌘-Taste, auf Touch-Geräten durch langes Tippen.')} checked={e.pagePreview} onChange={(pagePreview) => ed({ pagePreview })} />
      <LinkPreviewSettings checked={e.linkPreviews} play={e.playVideos} onChange={(patch) => ed(patch)} />
      <SettingsHeading>{t('Verhalten')}</SettingsHeading>
      <ToggleSetting name={t('Rechtschreibprüfung')} checked={e.spellcheck} onChange={(spellcheck) => ed({ spellcheck })} />
      <ToggleSetting name={t('Klammern automatisch schließen')} desc={t('( [ { und Anführungszeichen.')} checked={e.closeBrackets} onChange={(closeBrackets) => ed({ closeBrackets })} />
      {/* Like Obsidian's "Convert pasted HTML to Markdown" (2.18.3, Q-169); Mod+Shift+V stays plain text either way. */}
      <ToggleSetting
        name={t('Eingefügtes HTML in Markdown umwandeln')}
        desc={t('Überschriften, Listen und Links von Webseiten bleiben erhalten. Aus: immer als reiner Text. {k} fügt in beiden Fällen reinen Text ein.', { k: formatShortcut('Mod+Shift+V') })}
        checked={e.pasteHtmlToMarkdown}
        onChange={(pasteHtmlToMarkdown) => ed({ pasteHtmlToMarkdown })}
      />
      <ToggleSetting name={t('Markdown-Zeichen um die Auswahl setzen')} desc={t('Mit markiertem Text umschließen * _ ~ = ` die Auswahl, statt sie zu ersetzen.')} checked={e.pairMarkdown} onChange={(pairMarkdown) => ed({ pairMarkdown })} />
      <ToggleSetting name={t('Listen automatisch fortsetzen')} desc={t('Enter setzt Listen, Aufgaben und Zitate fort.')} checked={e.smartLists} onChange={(smartLists) => ed({ smartLists })} />
      <ToggleSetting name={t('Mit Tabs einrücken')} desc={t('Sonst mit Leerzeichen.')} checked={e.indentWithTabs} onChange={(indentWithTabs) => ed({ indentWithTabs })} />
      <SegmentedSetting
        name={t('Tab-Breite')}
        value={e.tabSize}
        options={[
          { value: 2, label: '2' },
          { value: 4, label: '4' },
        ]}
        onChange={(tabSize) => ed({ tabSize })}
      />
      <ToggleSetting name={t('Vim-Tastenbelegung')} desc={t('Modales Bearbeiten wie in Vim (Normal-, Einfüge- und Visual-Modus).')} checked={e.vim} onChange={(vim) => ed({ vim })} />
      <SettingsHeading>{t('Dateien')}</SettingsHeading>
      <ToggleSetting name={t('Löschen bestätigen')} desc={t('Vor dem Verschieben in den Papierkorb nachfragen. Endgültiges Löschen wird immer bestätigt.')} checked={confirmDelete} onChange={(confirmDelete) => set({ files: { confirmDelete } })} />
    </div>
  );
}

/* ---------------- Suche (Spotlight and Ask AI in the search) ---------------- */

function SearchSection() {
  const sp = useSettings((x) => x.settings.spotlight);
  const globalKey = hotkeyLabelNow('search.global') || '–';
  const aiOn = useAiAvailable();
  const ai = useSettings((x) => x.settings.ai);
  return (
    <div>
      <SettingsHeading>{t('Spotlight')}</SettingsHeading>
      <p className="hint flush-top">
        {t('Spotlight durchsucht Vault-Namen und die Inhalte aller Vaults als Overlay über der Seite. Es öffnet sich überall mit {key}, auch in einem Vault.', { key: globalKey })}
      </p>
      <SegmentedSetting
        name={t('Position')}
        desc={sp.position === 'top' ? t('Im oberen Drittel des Fensters, Ergebnisse darunter.') : t('Am unteren Rand, Ergebnisse klappen nach oben auf.')}
        value={sp.position}
        options={[
          { value: 'top', label: t('Oben') },
          { value: 'bottom', label: t('Unten') },
        ]}
        onChange={(position) => set({ spotlight: { position } })}
      />
      {aiOn && (
        <>
          <SettingsHeading>{t('Ask AI in der Suche')}</SettingsHeading>
          <ToggleSetting
            name={t('Ask AI in der Suche')}
            desc={t('Zeigt über den Ergebnissen „Ask AI“ und übergibt die Eingabe als Frage an den Chat. Gilt für Spotlight und die Suche der Startseite.')}
            checked={ai.inSearch}
            onChange={(inSearch) => set({ ai: { inSearch } })}
          />
          <ToggleSetting
            name={t('Enter fragt die KI')}
            desc={t('Enter in Spotlight und in der Suche der Startseite öffnet den Chat mit deiner Eingabe als Frage. Aus: Enter öffnet das erste Suchergebnis.')}
            checked={ai.spotlightEnter}
            disabled={!ai.inSearch}
            onChange={(spotlightEnter) => set({ ai: { spotlightEnter } })}
          />
          <ToggleSetting
            name={t('KI-Chats durchsuchen')}
            desc={t('Spotlight und die Suche der Startseite finden auch deine eigenen Chats aus Ask AI (Titel und Nachrichten, ohne archivierte und temporäre).')}
            checked={sp.searchChats}
            onChange={(searchChats) => set({ spotlight: { searchChats } })}
          />
        </>
      )}
    </div>
  );
}

/* ---------------- Startseite: what opens first ---------------- */

/** 2.36 A2: modules are `module:<id>`; the old kinds "ai"/"learn" read as their module (still accepted when stored). */
export function navTargetKey(target: NavTarget): string {
  if (target.kind === 'space') return `space:${target.spaceId}`;
  if (target.kind === 'module') return `module:${target.id}`;
  if (target.kind === 'ai' || target.kind === 'learn') return `module:${target.kind}`;
  return target.kind;
}

export function parseNavTargetKey(key: string): NavTarget {
  if (key.startsWith('space:')) return { kind: 'space', spaceId: key.slice(6) };
  if (key.startsWith('module:')) {
    const id = key.slice(7);
    return id === 'home' ? { kind: 'home' } : { kind: 'module', id };
  }
  if (key === 'lastVault') return { kind: key };
  return { kind: 'home' };
}

function StartPageSetting() {
  const nav = useSettings((x) => x.settings.navigation);
  const spaces = useSettings((x) => x.settings.home.spaces);
  const known = useModuleList();
  const defsAll = useModuleDefs();
  // The modules from the server's list (2.36 A2); a stored target that is not visible right now stays selectable.
  const shown = new Set((known ?? []).map((m) => m.id).filter((id) => id !== 'home'));
  for (const target of [nav.startTarget, nav.homeTarget]) {
    const key = navTargetKey(target);
    if (key.startsWith('module:')) shown.add(key.slice(7));
  }
  const options: [string, string][] = [
    ['home', t('Startseite (Standard)')],
    ...spaces.filter((sp) => sp.id !== 'default').map((sp) => [`space:${sp.id}`, `${t('Space')}: ${sp.name}`] as [string, string]),
    ['lastVault', t('Zuletzt geöffneter Vault')],
    ...defsAll.filter((m) => shown.has(m.manifest.id)).map((m) => [`module:${m.manifest.id}`, m.label()] as [string, string]),
    ...[...shown].filter((id) => !defsAll.some((m) => m.manifest.id === id)).map((id) => [`module:${id}`, known?.find((m) => m.id === id)?.name ?? id] as [string, string]),
  ];
  return (
    <div className="settings-start-page">
      <SettingsHeading>{t('Navigation & Startseite')}</SettingsHeading>
      <SelectSetting
        name={t('Beim Start öffnen')}
        desc={t('Welche Seite direkt nach dem Anmelden geöffnet wird.')}
        value={navTargetKey(nav.startTarget)}
        options={options}
        onChange={(k) => {
          const startTarget = parseNavTargetKey(k);
          set({
            navigation: { startTarget },
            overview: { startPage: startTarget.kind === 'lastVault' ? 'lastVault' : 'overview' },
          });
        }}
      />
      <ToggleSetting
        name={t('„Zur Startseite“ nutzt dasselbe Ziel wie der Start')}
        checked={nav.homeMatchesStart}
        onChange={(homeMatchesStart) => set({ navigation: { homeMatchesStart } })}
      />
      {!nav.homeMatchesStart && (
        <SelectSetting
          name={t('Ziel von „Zur Startseite“')}
          desc={t('Gilt beim Klick auf das Logo / den Home-Button in allen Modulen (Workspace, Ask AI, Lernen, Kurs, Archiv, Administration).')}
          value={navTargetKey(nav.homeTarget)}
          options={options}
          onChange={(k) => set({ navigation: { homeTarget: parseNavTargetKey(k) } })}
        />
      )}
    </div>
  );
}

/** 2.36 A4: which modules the area pill shows, and in which order (per user, follows them to every device). */
function ModulePillSetting() {
  const nav = useSettings((x) => x.settings.navigation);
  const known = useModuleList();
  const defsAll = useModuleDefs();
  const defs = defsAll.filter((m) => m.inPill && (!known || known.some((k) => k.id === m.manifest.id)));
  const shown = arrangeModules(defs, (m) => m.manifest.id, nav.modulesOrder, []);
  if (shown.length < 2) return null;
  const move = (i: number, by: -1 | 1) => set({ navigation: { modulesOrder: moveModule(nav.modulesOrder, shown.map((m) => m.manifest.id), shown[i].manifest.id, by) } });
  const toggle = (id: string, on: boolean) => set({ navigation: { modulesHidden: on ? nav.modulesHidden.filter((x) => x !== id) : [...new Set([...nav.modulesHidden, id])] } });
  return (
    <div className="settings-module-pill">
      <SettingsHeading>{t('Module in der Leiste')}</SettingsHeading>
      <p className="setting-desc">{t('Reihenfolge und Sichtbarkeit der Bereiche oben. Ausgeblendete bleiben über ihre Adresse und als Startziel erreichbar.')}</p>
      {shown.map((m, i) => {
        const id = m.manifest.id;
        const Icon = m.icon;
        const name = m.label();
        return (
          <SettingItem
            key={id}
            name={
              <span className="module-pill-name">
                <Icon size={15} aria-hidden="true" /> {name}
              </span>
            }
          >
            <span className="module-pill-actions">
              <button type="button" className="icon-btn" aria-label={t('{name} nach oben', { name })} title={t('Nach oben')} disabled={i === 0} onClick={() => move(i, -1)}>
                <ChevronUp size={15} />
              </button>
              <button type="button" className="icon-btn" aria-label={t('{name} nach unten', { name })} title={t('Nach unten')} disabled={i === shown.length - 1} onClick={() => move(i, 1)}>
                <ChevronDown size={15} />
              </button>
              <Toggle label={t('{name} in der Leiste zeigen', { name })} checked={id === 'home' || !nav.modulesHidden.includes(id)} disabled={id === 'home'} onChange={(on) => toggle(id, on)} />
            </span>
          </SettingItem>
        );
      })}
    </div>
  );
}

/* ---------------- Wortstatistik ---------------- */

/* ---------------- Galaxie ---------------- */

function GalaxySection() {
  const g = useSettings((s) => s.settings.galaxy);
  const theme = useSettings((s) => s.settings.appearance.appTheme);
  const customTheme = useSettings((s) => s.settings.appearance.customTheme);
  const info = useApp((s) => s.info);
  const serverShape = galaxyShapeLabel(info?.galaxyShape ?? 'spiral');
  // Custom themes follow their declared graphAdapter ('galaxy' | 'honey' | 'leaf' | 'classic').
  const graphFamily = baseThemeOf(theme === 'custom' ? (customTheme?.graphAdapter === 'galaxy' ? 'space' : customTheme?.graphAdapter) : theme);
  // Only the graph of the theme in use (2.34): Space has its galaxy forms, Honey honeycombs, Leaf the tree, Classic plain.
  return (
    <div>
      <SettingsHeading>{t('Graph-Ansicht')}</SettingsHeading>
      {graphFamily === 'space' && (
        <SelectSetting
          name={t('Graphenanordnung')}
          desc={t('Die Form der Galaxie auf der Anmeldeseite und in der Graph-Ansicht.')}
          value={g.shape}
          options={[['server', t('Wie der Server ({name})', { name: serverShape })], ...GALAXY_SHAPES.map((s) => [s, galaxyShapeLabel(s)] as [typeof s, string])]}
          onChange={(shape) => set({ galaxy: { shape } })}
        />
      )}
      {themeGraphHint(graphFamily) && <p className="hint">{themeGraphHint(graphFamily)}</p>}
      <SegmentedSetting
        name={t('Leistungsmodus')}
        desc={t('Weniger Animationen, kein Leuchten und ruhiger Graph – schont schwache Geräte und den Akku.')}
        value={g.lowPerf}
        options={[
          { value: 'server', label: t('Wie der Server ({state})', { state: info?.galaxyLowPerf ? t('An') : t('Aus') }) },
          { value: 'on', label: t('An') },
          { value: 'off', label: t('Aus') },
        ]}
        onChange={(lowPerf) => set({ galaxy: { lowPerf } })}
      />
      <ToggleSetting name={t('Kurse im Vault-Graphen zeigen')} desc={t('Kurse stehen unter „Lernen“; im Vault-Graphen erscheinen sie nur mit diesem Schalter.')} checked={g.showCourses === true} onChange={(showCourses) => set({ galaxy: { showCourses } })} />
      <p className="hint">{t('Gilt auf diesem Gerät auch für die Anmeldeseite, sobald du einmal angemeldet warst.')}</p>
    </div>
  );
}

export function WordStatsSection() {
  const w = useSettings((s) => s.settings.wordStats);
  return (
    <div>
      <SettingsHeading>{t('Wortstatistik')}</SettingsHeading>
      {/* Short labels as a segmented control, the combined wording as tooltip (2.18.3, Q-167; was a list in Q-93). */}
      <SegmentedSetting
        name={t('Statusleiste')}
        value={w.statusBar}
        options={[
          { value: 'time', label: t('Lesezeit'), title: t('Lesezeit und Wörter') },
          { value: 'words', label: t('Wörter') },
          { value: 'chars', label: t('Zeichen'), title: t('Zeichen und Wörter') },
          { value: 'off', label: t('Aus') },
        ]}
        onChange={(statusBar) => set({ wordStats: { statusBar } })}
      />
      <NumberSetting name={t('Lesegeschwindigkeit')} value={w.wordsPerMinute} min={50} max={1000} step={10} unit={t('Wörter/Minute')} onChange={(wordsPerMinute) => set({ wordStats: { wordsPerMinute } })} />
      <ToggleSetting name={t('Vault-Statistik in der Seitenleiste')} desc={t('Notizen, Wörter, Zeichen und Anhänge des ganzen Vaults (rechte Seitenleiste).')} checked={w.vaultPanel} onChange={(vaultPanel) => set({ wordStats: { vaultPanel } })} />
      <ToggleSetting name={t('Codeblöcke mitzählen')} checked={w.countCode} onChange={(countCode) => set({ wordStats: { countCode } })} />
      <ToggleSetting name={t('Eigenschaften mitzählen')} desc={t('Das YAML-Frontmatter am Anfang der Notiz.')} checked={w.countFrontmatter} onChange={(countFrontmatter) => set({ wordStats: { countFrontmatter } })} />
      <p className="hint">{t('Kennwortgeschützte Notizen werden erst nach dem Entsperren mitgezählt.')}</p>
    </div>
  );
}

/* ---------------- Sprache & Region ---------------- */

function LocaleSection() {
  const l = useSettings((s) => s.settings.locale);
  const [filter, setFilter] = useState('');
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
    } catch {
      return [browserTimeZone()];
    }
  }, []);
  const now = useMemo(() => new Date(), []);
  const shown = zones.filter((z) => !filter || z.toLowerCase().replace(/_/g, ' ').includes(filter.toLowerCase())).slice(0, 400);
  const preview = (tz: string) => new Intl.DateTimeFormat(locale(), { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(now);
  return (
    <div>
      <SettingsHeading>{t('Sprache & Region')}</SettingsHeading>
      <SegmentedSetting
        name={t('Sprache')}
        desc={t('Sprache der Oberfläche, der Datumsangaben und der Standard-Begrüßungen. „Automatisch“ folgt dem Browser.')}
        value={l.language}
        options={[
          { value: 'auto', label: t('Automatisch ({lang})', { lang: pickLanguage('auto', navigator.language) === 'de' ? 'Deutsch' : 'English' }) },
          { value: 'de', label: t('Deutsch') },
          { value: 'en', label: t('English') },
        ]}
        onChange={(language) => set({ locale: { language } })}
      />
      <SettingItem name={t('Zeitzone')} desc={t('Für Uhr, Begrüßung, Datumsangaben und tägliche Notizen. Aktuell: {zone}, {time}.', { zone: l.timeZone === 'auto' ? browserTimeZone() : l.timeZone, time: preview(l.timeZone === 'auto' ? browserTimeZone() : l.timeZone) })} wide>
        <div className="timezone-picker">
          <input className="input small" type="search" placeholder={t('Zeitzone suchen …')} aria-label={t('Zeitzone suchen')} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <select className="input small" size={8} aria-label={t('Zeitzone')} value={l.timeZone} onChange={(e) => set({ locale: { timeZone: e.target.value } })}>
            <option value="auto">{t('Automatisch (Browser: {zone})', { zone: browserTimeZone() })}</option>
            {shown.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, ' ')} · {preview(z)}
              </option>
            ))}
          </select>
        </div>
      </SettingItem>
    </div>
  );
}

/* ---------------- Tastenkürzel ---------------- */

function HotkeysSection() {
  const hotkeys = useSettings((s) => s.settings.hotkeys);
  const [q, setQ] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const catalog = useMemo(() => commandCatalog(), []);
  const effective = useMemo(() => new Map(catalog.map((c) => [c.id, effectiveHotkey(c.id, c.hotkey, hotkeys)])), [catalog, hotkeys]);
  // Commands of the start page and of a vault never run at the same time, so they may share a key;
  // global commands conflict with everything, the AI shortcuts also with the vault's (its AI panel).
  const conflicts = useMemo(() => {
    const out = new Set<string>();
    for (const a of catalog) {
      const ka = effective.get(a.id);
      if (!ka) continue;
      for (const b of catalog) {
        if (a === b || effective.get(b.id) == null || normalizeSpec(effective.get(b.id)!) !== normalizeSpec(ka)) continue;
        if (hotkeyScopesClash(a.scope, b.scope)) out.add(a.id);
      }
    }
    return out;
  }, [catalog, effective]);

  useEffect(() => {
    if (!recording) return;
    setRecordingHotkey(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (cancelsRecording(e)) return setRecording(null);
      const spec = eventToSpec(e, isMac(), BARE_HOTKEYS.has(recording));
      if (!spec || !acceptsRecorded(recording, spec)) return;
      set({ hotkeys: { ...hotkeys, [recording]: spec } });
      setRecording(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      setRecordingHotkey(false);
    };
  }, [recording, hotkeys]);

  const list = catalog.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || (effective.get(c.id) ?? '').toLowerCase().includes(q.toLowerCase()));
  const reset = (id: string) => {
    const next = { ...hotkeys };
    delete next[id];
    set({ hotkeys: next });
  };
  return (
    <div>
      <SettingsHeading>{t('Tastenkürzel')}</SettingsHeading>
      <p className="hint">
        {t('Klicke auf ein Kürzel und drücke die neue Tastenkombination (Esc bricht ab).')}{' '}
        {t('{mod} gilt auf jedem Gerät passend ({other} auf {os}). Editor-Kürzel wirken, solange der Editor den Fokus hat.', { mod: isMac() ? '⌘' : t('Strg'), other: isMac() ? t('Strg') : '⌘', os: isMac() ? 'Windows/Linux' : 'macOS' })}
      </p>
      <div className="row" style={{ gap: 6, margin: '8px 0' }}>
        <Search size={15} className="faint" />
        <input className="input small" style={{ flex: 1 }} placeholder={t('Befehl oder Kürzel suchen …')} aria-label={t('Befehl suchen')} value={q} onChange={(e) => setQ(e.target.value)} />
        {Object.keys(hotkeys).length > 0 && (
          <button
            className="btn small ghost"
            onClick={async () => {
              if (await confirm({ title: t('Alle Tastenkürzel zurücksetzen?'), message: t('Deine Änderungen an den Kürzeln werden verworfen.'), okLabel: t('Zurücksetzen'), danger: true })) set({ hotkeys: {} });
            }}
          >
            <RotateCcw size={14} /> {t('Alle zurücksetzen')}
          </button>
        )}
      </div>
      {list.map((c) => {
        const hk = effective.get(c.id) ?? null;
        const changed = c.id in hotkeys;
        const conflict = conflicts.has(c.id);
        // Q-20: in the browser some keys never reach the page (⌘W, ⌘N …) – say so instead of a silent shortcut.
        const blocked = !!hk && blockedByBrowser(hk);
        return (
          <div key={c.id} className="hotkey-row" data-command={c.id}>
            <span className="hotkey-name">
              {c.name}
              {c.editor && <Code2 size={12} className="faint" style={{ marginLeft: 6, verticalAlign: '-1px' }} aria-label={t('Editor')} />}
            </span>
            <button
              type="button"
              className={`hotkey-chip ${recording === c.id ? 'recording' : ''} ${conflict || blocked ? 'conflict' : ''}`}
              aria-label={t('Kürzel für {name} ändern', { name: c.name })}
              title={conflict ? t('Dieses Kürzel ist mehrfach vergeben') : blocked ? t('Dieses Kürzel fängt der Browser ab; es wirkt nur in der App.') : t('Ändern')}
              onClick={() => setRecording(recording === c.id ? null : c.id)}
            >
              {recording === c.id ? t('Taste drücken …') : hk ? formatShortcut(hk) : t('Ohne')}
            </button>
            {blocked && recording !== c.id && <span className="hotkey-blocked">{t('Im Browser belegt')}</span>}
            {hk && (
              <button className="icon-btn small" aria-label={t('Kürzel für {name} entfernen', { name: c.name })} title={t('Kürzel entfernen')} onClick={() => set({ hotkeys: { ...hotkeys, [c.id]: null } })}>
                <Trash2 size={13} />
              </button>
            )}
            {changed && (
              <button className="icon-btn small" aria-label={t('Kürzel für {name} zurücksetzen', { name: c.name })} title={t('Zurücksetzen{value}', { value: c.hotkey ? ` (${formatShortcut(c.hotkey)})` : '' })} onClick={() => reset(c.id)}>
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Link cards (2.24): the two switches and what the server does instead of the browser. */
function LinkPreviewSettings({ checked, play, onChange }: { checked: boolean; play: boolean; onChange: (patch: { linkPreviews?: boolean; playVideos?: boolean }) => void }) {
  const allowed = useApp((s) => s.info?.linkPreviews !== false);
  return (
    <>
      <ToggleSetting
        name={t('Links als Vorschau anzeigen')}
        desc={
          allowed
            ? t('Steht ein Web-Link allein in einer Zeile, zeigen Editor, Leseansicht und KI-Chat eine Karte mit Titel, Bild und Beschreibung. Links im Text bleiben normale Links. Für eine Notiz abschalten: Eigenschaft „linkvorschau: false“.')
            : t('Auf diesem Server hat der Admin die Link-Vorschau abgeschaltet.')
        }
        checked={checked && allowed}
        disabled={!allowed}
        onChange={(linkPreviews) => onChange({ linkPreviews })}
      />
      <ToggleSetting
        name={t('Videos direkt abspielen')}
        desc={t('YouTube-Videos laufen in der Notiz, über youtube-nocookie.com. Aus: Ein Klick öffnet das Video in einem neuen Tab.')}
        checked={play}
        disabled={!allowed || !checked}
        onChange={(playVideos) => onChange({ playVideos })}
      />
      {allowed && (
        <div className="link-privacy">
          <ShieldCheck size={16} aria-hidden="true" />
          <div>
            <b>{t('Datenschutz:')}</b>{' '}
            {t('Titel, Bild und Beschreibung holt der Server, nicht dein Browser. Die Seite sieht nur den Server, ohne deine Cookies, ohne Tracking im Browser. Die Ergebnisse und Bilder liegen 7 Tage im Zwischenspeicher. Erst wenn du ein Video abspielst, lädt dein Browser den Player von youtube-nocookie.com.')}
          </div>
        </div>
      )}
    </>
  );
}
