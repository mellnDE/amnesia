import { useEffect, useState } from 'react';
import { FileCode, FileWarning, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { FORBIDDEN_NAME_CHARS, mergeVaultSettings, resolveVaultSettings, type InvalidNameEntry, type VaultSettings, type VaultSettingsPatch, t as tr, tn } from '@vault/shared';
import { countFolders } from '../lib/counts';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { confirm, EmptyState, prompt, Skeleton } from '../components/ui';
import { useHeldHeight } from '../lib/held-height';
import { CssEditor } from '../components/CssEditor';
import { fillNodes } from '../components/fill-nodes';
import { confirmDiscard, NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, TextSetting, Toggle, ToggleSetting, useAnyUnsaved } from '../components/settings-ui';
import { formatDate } from '../lib/date-format';
import { useWorkspace, useWorkspaceStore } from './store';
import { dailyNotePreview } from './daily-nav';

/**
 * Vault configuration shared by all members, stored in the vault's `.vault/settings.json`
 * (changes reach all open clients live). Only the owner can change it.
 */
function useVaultConfig(): { settings: VaultSettings; readOnly: boolean; update: (patch: VaultSettingsPatch) => Promise<boolean> } {
  const store = useWorkspaceStore();
  const settings = useWorkspace((s) => s.vaultSettings);
  const readOnly = !useWorkspace((s) => s.perms.settings);
  /** Resolves `true` once the server stored the patch, `false` when it refused (W-4: "Gespeichert" only then). */
  const update = (patch: VaultSettingsPatch): Promise<boolean> => {
    const s = store.getState();
    // Optimistic: the switch reacts at once; the server's answer (and the live push) follow.
    s.setVaultConfig(resolveVaultSettings(mergeVaultSettings(s.vaultSettings, patch)), s.typesVersion);
    return api.updateVaultSettings(s.vault.id, patch).then(
      (next) => {
        store.getState().setVaultConfig(next, store.getState().typesVersion);
        return true;
      },
      (e) => {
        toastError(e);
        void api
          .vaultSettings(s.vault.id)
          .then((v) => store.getState().setVaultConfig(v, store.getState().typesVersion))
          .catch(() => undefined);
        return false;
      },
    );
  };
  return { settings, readOnly, update };
}

function ReadOnlyHint({ readOnly }: { readOnly: boolean }) {
  return readOnly ? <p className="hint">{tr('Nur der Besitzer des Vaults kann diese Einstellungen ändern. Sie gelten für alle Mitglieder.')}</p> : <p className="hint">{fillNodes(tr('Gilt für alle Mitglieder. Gespeichert in {file} im Vault.'), { file: <code>.vault/settings.json</code> })}</p>;
}

/* ---------------- Struktur ---------------- */

export function StructureTab() {
  const store = useWorkspaceStore();
  const { settings, readOnly, update } = useVaultConfig();
  const canWrite = useWorkspace((s) => s.perms.write);
  const order = useWorkspace((s) => s.order);
  const st = settings.structure;
  return (
    <div>
      <SettingsHeading>{tr('Struktur')}</SettingsHeading>
      <ReadOnlyHint readOnly={readOnly} />
      <SegmentedSetting
        name={tr('Sortierung im Dateibaum')}
        desc={tr('Bei eigener Reihenfolge ordnest du Dateien und Ordner per Drag & Drop oder über Rechtsklick → Nach oben/unten. Die Reihenfolge gilt für alle Mitglieder (.vault/order.json).')}
        value={st.sort}
        options={[
          { value: 'alphabetical', label: tr('Alphabetisch') },
          { value: 'custom', label: tr('Eigene Reihenfolge') },
        ]}
        onChange={(sort) => update({ structure: { sort } })}
        disabled={readOnly}
      />
      <ToggleSetting name={tr('Ordner zuerst')} desc={tr('Ordner stehen vor den Dateien – auch in der eigenen Reihenfolge.')} checked={st.foldersFirst} onChange={(foldersFirst) => update({ structure: { foldersFirst } })} disabled={readOnly} />
      <SegmentedSetting
        name={tr('Neue und noch nicht einsortierte Einträge')}
        desc={tr('Alphabetisch sortiert, hinter oder vor der eigenen Reihenfolge.')}
        value={st.unsorted}
        options={[
          { value: 'end', label: tr('Am Ende') },
          { value: 'start', label: tr('Am Anfang') },
        ]}
        onChange={(unsorted) => update({ structure: { unsorted } })}
        disabled={readOnly || st.sort !== 'custom'}
      />
      <SettingItem name={tr('Eigene Reihenfolge zurücksetzen')} desc={tr('{folders} mit eigener Reihenfolge.', { folders: countFolders(Object.keys(order).length) })}>
        <button
          className="btn small"
          disabled={!canWrite || !Object.keys(order).length}
          onClick={async () => {
            if (!(await confirm({ title: tr('Reihenfolge zurücksetzen?'), message: tr('Alle Ordner werden wieder alphabetisch sortiert.'), okLabel: tr('Zurücksetzen'), danger: true }))) return;
            const vaultId = store.getState().vault.id;
            const remaining = { ...store.getState().order };
            for (const folder of Object.keys(order)) {
              try {
                await api.setFileOrder(vaultId, folder, []);
                delete remaining[folder];
              } catch (e) {
                toastError(e);
              }
            }
            store.getState().setOrder(remaining);
          }}
        >
          <RotateCcw size={14} /> {tr('Zurücksetzen')}
        </button>
      </SettingItem>
    </div>
  );
}

/* ---------------- Dateien & Links ---------------- */

export function FilesTab() {
  const { settings, readOnly, update } = useVaultConfig();
  const f = settings.files;
  return (
    <div>
      <SettingsHeading>{tr('Dateien & Links')}</SettingsHeading>
      <ReadOnlyHint readOnly={readOnly} />
      {/* Short labels as a segmented control, the long wording as tooltip, like "Format neuer Links" (2.18.3, Q-167;
          lists before, Q-93). The third choice opens a field below. */}
      <SegmentedSetting
        name={tr('Speicherort für neue Notizen')}
        value={f.newNoteLocation}
        options={[
          { value: 'root', label: tr('Hauptordner'), title: tr('Vault-Hauptordner') },
          { value: 'current', label: tr('Neben Notiz'), title: tr('Ordner der aktuellen Notiz') },
          { value: 'folder', label: tr('Ordner …'), title: tr('In diesem Ordner …') },
        ]}
        onChange={(newNoteLocation) => update({ files: { newNoteLocation } })}
        disabled={readOnly}
      />
      {f.newNoteLocation === 'folder' && <TextSetting name={tr('Ordner für neue Notizen')} value={f.newNoteFolder} placeholder={tr('z. B. Eingang')} onChange={(newNoteFolder) => update({ files: { newNoteFolder } })} disabled={readOnly} />}
      <SegmentedSetting
        name={tr('Speicherort für neue Anhänge')}
        desc={tr('Eingefügte und hineingezogene Bilder und Dateien.')}
        value={f.attachmentLocation}
        options={[
          { value: 'same', label: tr('Neben Notiz'), title: tr('Im Ordner der Notiz') },
          { value: 'subfolder', label: tr('Unterordner'), title: tr('In einem Unterordner der Notiz') },
          { value: 'folder', label: tr('Ordner …'), title: tr('In diesem Ordner …') },
        ]}
        onChange={(attachmentLocation) => update({ files: { attachmentLocation } })}
        disabled={readOnly}
      />
      {f.attachmentLocation === 'subfolder' && <TextSetting name={tr('Name des Unterordners')} value={f.attachmentSubfolder} onChange={(attachmentSubfolder) => update({ files: { attachmentSubfolder } })} disabled={readOnly} />}
      {f.attachmentLocation === 'folder' && <TextSetting name={tr('Ordner für Anhänge')} value={f.attachmentFolder} onChange={(attachmentFolder) => update({ files: { attachmentFolder } })} disabled={readOnly} />}
      {/* Three short choices: one segmented control (2.18.2, Q-93); the long wording as tooltip. */}
      <SegmentedSetting
        name={tr('Format neuer Links')}
        desc={tr('Gilt für neue Links: beim Einfügen, Hineinziehen, Umbenennen und Verschieben.')}
        value={f.linkFormat}
        options={[
          { value: 'shortest', label: tr('Kürzester Pfad') },
          { value: 'relative', label: tr('Relativ'), title: tr('Relativ zur Notiz') },
          { value: 'absolute', label: tr('Absolut'), title: tr('Absoluter Pfad im Vault') },
        ]}
        onChange={(linkFormat) => update({ files: { linkFormat } })}
        disabled={readOnly}
      />
      <ToggleSetting
        name={tr('[[Wikilinks]] verwenden')}
        desc={tr('Erzeugt [[Wikilinks]] und ![[Einbettungen]] statt Markdown-Links und -Bildern. Ausgeschaltet entstehen Links wie [Notiz](Notiz.md) und ![](Bild.png).')}
        checked={f.useWikilinks}
        onChange={(useWikilinks) => update({ files: { useWikilinks } })}
        disabled={readOnly}
      />
      <ToggleSetting
        name={tr('Interne Links automatisch aktualisieren')}
        desc={tr('Beim Umbenennen oder Verschieben werden Links in allen anderen Notizen angepasst ([[…]], ![[…]] und Markdown-Links).')}
        checked={f.updateLinks}
        onChange={(updateLinks) => update({ files: { updateLinks } })}
        disabled={readOnly}
      />
      <SegmentedSetting
        name={tr('Gelöschte Dateien')}
        desc={tr('Notizen bleiben in jedem Fall unter „Gelöschte Dateien“ im Versionsverlauf wiederherstellbar.')}
        value={f.deleteMode}
        options={[
          { value: 'trash', label: tr('Papierkorb (.trash)'), title: tr('In den Papierkorb des Vaults (.trash)') },
          { value: 'permanent', label: tr('Endgültig löschen') },
        ]}
        onChange={(deleteMode) => update({ files: { deleteMode } })}
        disabled={readOnly}
      />
      <InvalidNames />
    </div>
  );
}

/** "N files / folders / entries … hidden": files or folders when the list holds only one kind (and is complete). */
export function invalidNamesCount(found: { entries: InvalidNameEntry[]; total: number }): string {
  const n = found.total;
  const complete = found.entries.length === n;
  if (complete && found.entries.every((e) => e.type === 'file')) return tn(n, '1 Datei mit einem Namen, der hier nicht geht, ist ausgeblendet', '{n} Dateien mit Namen, die hier nicht gehen, sind ausgeblendet');
  if (complete && found.entries.every((e) => e.type === 'folder')) return tn(n, '1 Ordner mit einem Namen, der hier nicht geht, ist ausgeblendet', '{n} Ordner mit Namen, die hier nicht gehen, sind ausgeblendet');
  return tn(n, '1 Eintrag mit einem Namen, der hier nicht geht, ist ausgeblendet', '{n} Einträge mit Namen, die hier nicht gehen, sind ausgeblendet');
}

/** Why the app does not take a name (the server's reason), short. */
export function invalidNameText(e: InvalidNameEntry): string {
  const why = e.reason === 'end' ? tr('Endet mit Punkt oder Leerzeichen') : e.reason === 'long' ? tr('Name länger als 255 Zeichen') : tr('Nicht erlaubte Zeichen: {chars}', { chars: [...(e.chars ?? '')].join(' ') });
  return e.type === 'folder' ? `${tr('Ordner samt Inhalt')} · ${why}` : why;
}

/**
 * Files and folders on disk whose names the app does not allow (made outside it): the tree leaves them out (Q-205),
 * here they are named with the reason (2.19). Nothing when there are none; only what this session may see.
 */
export function InvalidNamesList({ found }: { found: { entries: InvalidNameEntry[]; total: number } }) {
  const more = found.total - found.entries.length;
  return (
    <SettingItem
      wide
      name={
        <span className="invalid-names-title">
          <FileWarning size={14} aria-hidden="true" /> {invalidNamesCount(found)}
        </span>
      }
      desc={tr('Sie liegen weiter im Vault-Ordner, fehlen aber im Dateibaum, in der Suche und im Export. Benenne sie in Obsidian oder im Dateimanager um – ohne {chars} und ohne Punkt oder Leerzeichen am Ende.', { chars: FORBIDDEN_NAME_CHARS.join(' ') })}
    >
      <ul className="invalid-names">
        {found.entries.map((e) => (
          <li key={e.path}>
            <code>{e.type === 'folder' ? e.path + '/' : e.path}</code>
            <span className="hint">{invalidNameText(e)}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="hint">{tr('… und {n} weitere', { n: more })}</p>}
    </SettingItem>
  );
}

function InvalidNames() {
  const vaultId = useWorkspace((s) => s.vault.id);
  const [found, setFound] = useState<{ entries: InvalidNameEntry[]; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    api.invalidNames(vaultId).then(
      (r) => live && setFound(r),
      () => undefined, // only a hint: nothing shown when it cannot be loaded
    );
    return () => {
      live = false;
    };
  }, [vaultId]);
  return found?.total ? <InvalidNamesList found={found} /> : null;
}

/* ---------------- Inhaltsverzeichnis ---------------- */

export function TocTab() {
  const { settings, readOnly, update } = useVaultConfig();
  const t = settings.toc;
  const levels: [number, string][] = [1, 2, 3, 4, 5, 6].map((n) => [n, `H${n}`]);
  return (
    <div>
      <SettingsHeading>{tr('Inhaltsverzeichnis')}</SettingsHeading>
      <ReadOnlyHint readOnly={readOnly} />
      <p className="hint">
        {fillNodes(tr('Einfügen über die Befehlspalette („Inhaltsverzeichnis einfügen/aktualisieren“) oder Rechtsklick → Absatz. Das Verzeichnis steht zwischen {start} und {end}.'), { start: <code>{'<!-- toc -->'}</code>, end: <code>{'<!-- /toc -->'}</code> })}
      </p>
      <SegmentedSetting
        name={tr('Einträge als')}
        value={t.linkStyle}
        options={[
          { value: 'wikilink', label: tr('Wikilinks'), title: tr('Wikilinks [[#Überschrift]]') },
          { value: 'markdown', label: tr('Markdown-Links'), title: tr('Markdown-Links [Text](#…)') },
          { value: 'text', label: tr('Nur Text') },
        ]}
        onChange={(linkStyle) => update({ toc: { linkStyle } })}
        disabled={readOnly}
      />
      <SegmentedSetting
        name={tr('Listenart')}
        value={t.listStyle}
        options={[
          { value: 'bullet', label: tr('Aufzählung (–)') },
          { value: 'numbered', label: tr('Nummeriert (1.)') },
        ]}
        onChange={(listStyle) => update({ toc: { listStyle } })}
        disabled={readOnly}
      />
      <SelectSetting name={tr('Überschriften ab Ebene')} value={t.minLevel} options={levels} onChange={(minLevel) => update({ toc: { minLevel } })} disabled={readOnly} />
      <SelectSetting name={tr('Überschriften bis Ebene')} value={t.maxLevel} options={levels} onChange={(maxLevel) => update({ toc: { maxLevel } })} disabled={readOnly} />
      <SegmentedSetting
        name={tr('Einrückung')}
        value={t.indent}
        options={[
          { value: '2', label: tr('2 Leerzeichen') },
          { value: '4', label: tr('4 Leerzeichen') },
          { value: 'tab', label: tr('Tabulator') },
        ]}
        onChange={(indent) => update({ toc: { indent } })}
        disabled={readOnly}
      />
      <TextSetting name={tr('Titel über dem Verzeichnis')} desc={tr('Leer = kein Titel.')} value={t.title} placeholder={tr('z. B. Inhalt')} onChange={(title) => update({ toc: { title } })} disabled={readOnly} />
      <ToggleSetting
        name={tr('Automatisch aktualisieren')}
        desc={tr('Vorhandene Inhaltsverzeichnisse werden beim Bearbeiten der Notiz nachgeführt.')}
        checked={t.autoUpdate}
        onChange={(autoUpdate) => update({ toc: { autoUpdate } })}
        disabled={readOnly}
      />
    </div>
  );
}

/* ---------------- Notizen & Vorlagen ---------------- */

export function NotesTab() {
  const { settings, readOnly, update } = useVaultConfig();
  const d = settings.dailyNotes;
  const t = settings.templates;
  const now = new Date();
  return (
    <div>
      <SettingsHeading>{tr('Tägliche Notizen')}</SettingsHeading>
      <ReadOnlyHint readOnly={readOnly} />
      <TextSetting
        name={tr('Datumsformat')}
        desc={
          <>
            {fillNodes(tr('Name der Notiz, z. B. {short} oder {long}; Text in [Klammern] bleibt immer erhalten. Vorschau: {preview}'), { short: <code>YYYY-MM-DD</code>, long: <code>{tr('dddd, D. MMMM YYYY')}</code>, preview: <strong>{dailyNotePreview(d.format, now)}</strong> })}
          </>
        }
        value={d.format}
        validate={(v) => !!v.trim()}
        onChange={(format) => update({ dailyNotes: { format } })}
        disabled={readOnly}
      />
      <TextSetting name={tr('Ordner')} desc={tr('Leer = Vault-Hauptordner.')} value={d.folder} placeholder={tr('z. B. Tagebuch')} onChange={(folder) => update({ dailyNotes: { folder } })} disabled={readOnly} />
      <TextSetting name={tr('Vorlage')} desc={tr('Pfad einer Notiz, die als Vorlage dient (optional).')} value={d.template} placeholder={tr('z. B. Vorlagen/Tag')} onChange={(template) => update({ dailyNotes: { template } })} disabled={readOnly} />
      <SettingsHeading>{tr('Vorlagen')}</SettingsHeading>
      <p className="hint">
        {fillNodes(tr('„Vorlage einfügen“ (Befehlspalette) fügt eine Notiz aus dem Vorlagenordner ein. Platzhalter: {placeholders}.'), {
          placeholders: (
            <>
              <code>{'{{title}}'}</code>, <code>{'{{date}}'}</code>, <code>{'{{time}}'}</code>, <code>{'{{date:FORMAT}}'}</code>
            </>
          ),
        })}
      </p>
      <TextSetting name={tr('Vorlagenordner')} value={t.folder} onChange={(folder) => update({ templates: { folder } })} disabled={readOnly} />
      <TextSetting name={tr('Datumsformat')} desc={<>{tr('Text in [Klammern] bleibt immer erhalten.')} {tr('Vorschau:')} {formatDate(now, t.dateFormat)}</>} value={t.dateFormat} validate={(v) => !!v.trim()} onChange={(dateFormat) => update({ templates: { dateFormat } })} disabled={readOnly} />
      <TextSetting name={tr('Zeitformat')} desc={<>{tr('Text in [Klammern] bleibt immer erhalten.')} {tr('Vorschau:')} {formatDate(now, t.timeFormat)}</>} value={t.timeFormat} validate={(v) => !!v.trim()} onChange={(timeFormat) => update({ templates: { timeFormat } })} disabled={readOnly} />
    </div>
  );
}

/* ---------------- Versionen ---------------- */

export function HistoryRetentionTab() {
  const store = useWorkspaceStore();
  const { settings, readOnly, update } = useVaultConfig();
  const h = settings.history;
  return (
    <div>
      <SettingsHeading>{tr('Versionsverlauf')}</SettingsHeading>
      <p className="hint">{tr('Versionen liegen auf dem Server, nicht im Vault-Ordner – so bleiben auch kennwortgeschützte Notizen geschützt. Hier legst du fest, wie oft und wie lange.')}</p>
      <SegmentedSetting
        name={tr('Sicherung höchstens alle')}
        value={h.intervalMinutes}
        options={[
          // Short labels so the four fit side by side (also at 375 px); the full wording as tooltip (Q-93).
          ...[1, 5, 15].map((n) => ({ value: n, label: tr('{n} Min.', { n }), title: tn(n, '{n} Minute', '{n} Minuten') })),
          { value: 60, label: tr('1 Std.'), title: tr('1 Stunde') },
        ]}
        onChange={(intervalMinutes) => update({ history: { intervalMinutes } })}
        disabled={readOnly}
      />
      <NumberSetting name={tr('Versionen pro Datei')} desc={tr('0 = unbegrenzt.')} value={h.maxVersions} min={0} max={10000} onChange={(maxVersions) => update({ history: { maxVersions } })} disabled={readOnly} />
      <NumberSetting name={tr('Aufbewahren für')} desc={tr('Ältere Versionen werden entfernt, die neueste bleibt immer. 0 = unbegrenzt.')} value={h.maxDays} min={0} max={3650} unit={tr('Tage')} onChange={(maxDays) => update({ history: { maxDays } })} disabled={readOnly} />
      <SettingItem name={tr('Gelöschte Dateien')} desc={tr('Notizen, die gelöscht wurden, aus ihren Versionen wiederherstellen.')}>
        <button className="btn small" onClick={() => store.getState().setModal('history', '')}>
          {tr('Anzeigen')}
        </button>
      </SettingItem>
    </div>
  );
}

/* ---------------- CSS-Snippets ---------------- */

export function SnippetsTab() {
  const vaultId = useWorkspace((s) => s.vault.id);
  const { settings, readOnly, update } = useVaultConfig();
  const [list, setList] = useState<{ name: string; css: string; enabled: boolean }[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const unsaved = useAnyUnsaved();
  const load = () => api.snippets(vaultId).then(setList, toastError);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultId, settings.snippets.join('|')]);

  // 85 px: the empty state „Noch keine Snippets.“, the most common first state (measured).
  const held = useHeldHeight(`vault.held.snippets.${vaultId}`, list === null, 85);
  const setActive = (name: string, on: boolean) => update({ snippets: on ? [...new Set([...settings.snippets, name])] : settings.snippets.filter((n) => n !== name) });
  return (
    <div>
      <SettingsHeading>{tr('CSS-Snippets')}</SettingsHeading>
      <p className="hint">
        {fillNodes(tr('Eigenes CSS für alle Mitglieder dieses Vaults, gespeichert in {folder}. Es wirkt nur in Notizen (Editor und Leseansicht), nicht auf die App drumherum. Externe Adressen ({imports}, {urls}), Schriften, Animationen und feste Positionen werden aus Sicherheitsgründen entfernt. Jedes Mitglied kann Vault-Snippets in seinen Einstellungen abschalten.'), { folder: <code>.vault/snippets/</code>, imports: <code>@import</code>, urls: <code>url(https://…)</code> })}
      </p>
      {/* The list's height of the last time while it loads (2.25.1, Prüfbericht P6-a: „Snippet anlegen“ jumped 53 px). */}
      <div ref={held.ref} style={held.style}>
      {list === null && <Skeleton variant="rows" count={1} height={44} />}
      {list?.length === 0 && <EmptyState compact icon={<FileCode size={20} />} title={tr('Noch keine Snippets.')} hint={readOnly ? undefined : tr('Mit „Snippet anlegen“ legst du CSS für alle Mitglieder an.')} />}
      {list?.map((sn) => (
        <div key={sn.name}>
          <div className="skin-row">
            <span className="skin-name">{sn.name}</span>
            <Toggle label={tr('Snippet {name} aktiv', { name: sn.name })} checked={settings.snippets.includes(sn.name)} onChange={(v) => setActive(sn.name, v)} disabled={readOnly} />
            {!readOnly && (
              <>
                <button className="btn small ghost" aria-expanded={editing === sn.name} onClick={async () => (await confirmDiscard(unsaved)) && setEditing(editing === sn.name ? null : sn.name)}>
                  {editing === sn.name ? tr('Schließen') : tr('Bearbeiten')}
                </button>
                <button
                  className="icon-btn small"
                  aria-label={tr('Snippet {name} löschen', { name: sn.name })}
                  onClick={async () => {
                    if (!(await confirm({ title: tr('Snippet löschen?'), message: tr('„{name}.css“ wird aus dem Vault entfernt.', { name: sn.name }), okLabel: tr('Löschen'), danger: true }))) return;
                    await api.deleteSnippet(vaultId, sn.name).catch(toastError);
                    void load();
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
          {editing === sn.name && (
            <CssEditor
              label={tr('CSS von {name}', { name: sn.name })}
              value={sn.css}
              maxBytes={128 * 1024}
              onSave={async (code) => {
                try {
                  await api.setSnippet(vaultId, sn.name, code);
                  toast(tr('Snippet gespeichert'), 'success');
                  // The server removes external addresses: the cleaned text comes back with the list.
                  void load();
                  return true;
                } catch (e) {
                  toastError(e);
                  return false;
                }
              }}
            />
          )}
        </div>
      ))}
      </div>
      {!readOnly && (
        <button
          className="btn small list-add-btn"
          onClick={async () => {
            if (!(await confirmDiscard(unsaved))) return;
            const name = await prompt({ title: tr('Neues CSS-Snippet'), label: tr('Name'), okLabel: tr('Anlegen'), placeholder: tr('z. B. Überschriften') });
            if (!name) return;
            try {
              await api.setSnippet(vaultId, name, '/* CSS für alle Mitglieder */\n');
              update({ snippets: [...new Set([...settings.snippets, name.trim()])] });
              await load();
              setEditing(name.trim());
            } catch (e) {
              toastError(e);
            }
          }}
        >
          <Plus size={14} /> {tr('Snippet anlegen')}
        </button>
      )}
    </div>
  );
}
