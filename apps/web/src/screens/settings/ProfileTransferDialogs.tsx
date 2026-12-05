import { useRef, useState } from 'react';
import { AlertTriangle, Download, RotateCcw, Upload } from 'lucide-react';
import {
  PROFILE_EXPORT_MAX_BYTES,
  parseProfileJson,
  t,
  type ProfileModuleKey,
  type UserSettings,
  type VaultProfileV1,
} from '@vault/shared';
import { api } from '../../lib/connection';
import { applyLocale, applySettings, setCachedOwnTheme, settingsNow, syncOwnTheme, useSettings, type OwnThemeFlags } from '../../lib/settings';
import { toast, toastError } from '../../lib/store';

const MODULE_OPTIONS: { id: ProfileModuleKey; label: () => string }[] = [
  { id: 'design', label: () => t('Design, Theme, Akzent & Ecken-Radius') },
  { id: 'spaces', label: () => t('Startseite, eigene Spaces & Home-Ziel') },
  { id: 'editor', label: () => t('Editor-Einstellungen') },
  { id: 'hotkeys', label: () => t('Tastenkürzel') },
  { id: 'wordStats', label: () => t('Wortstatistik') },
  { id: 'locale', label: () => t('Sprache & Region') },
];

export function ProfileTransferSection() {
  const [exportMods, setExportMods] = useState<Set<ProfileModuleKey>>(
    () => new Set(['design', 'spaces', 'editor', 'hotkeys', 'wordStats', 'locale']),
  );
  const [includePersonal, setIncludePersonal] = useState(false);
  const [includeCustom, setIncludeCustom] = useState(false);
  const [exporting, setExporting] = useState(false);

  const fileInput = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<VaultProfileV1 | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [allowCustomWidgets, setAllowCustomWidgets] = useState(false);
  const [allowCssSkins, setAllowCssSkins] = useState(false);
  const [importing, setImporting] = useState(false);
  const [undoSnapshot, setUndoSnapshot] = useState<{ settings: UserSettings; ownTheme: OwnThemeFlags } | null>(null);

  const toggleMod = (id: ProfileModuleKey) => {
    setExportMods((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const doExport = async () => {
    if (!exportMods.size) return;
    setExporting(true);
    try {
      const profile = await api.exportProfile({
        modules: [...exportMods],
        personal: includePersonal,
        custom: includeCustom,
      });
      const json = JSON.stringify(profile, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vault-profile-${new Date().toISOString().slice(0, 10)}.v1.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(t('Profil exportiert (ohne Passwörter, Tokens oder Secrets)'), 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setExporting(false);
    }
  };

  const onFilePick = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > PROFILE_EXPORT_MAX_BYTES) {
      toast(t('Datei zu groß (max. 256 KB)'), 'error');
      return;
    }
    try {
      const text = await file.text();
      const prof = parseProfileJson(text);
      setParsed(prof);
      setAllowCustomWidgets(false);
    } catch (e) {
      toastError(e);
    }
  };

  const hasCustomWidgets = !!parsed?.modules.spaces?.home.spaces?.some((sp) =>
    sp.widgets.some((w: any) => w.type === 'custom'),
  );
  const cssSkinCount = parsed?.modules.design?.css?.skins?.length ?? 0;

  const applyServerSettings = (next: UserSettings, ownTheme?: OwnThemeFlags) => {
    applyLocale(next);
    useSettings.setState({ settings: next, loaded: true, ownCache: true, ...(ownTheme ? { ownTheme } : {}) });
    if (ownTheme) setCachedOwnTheme(ownTheme);
    applySettings(next);
    try {
      localStorage.setItem('vault.settings', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const doImport = async () => {
    if (!parsed) return;
    setImporting(true);
    const snapshot = { settings: settingsNow(), ownTheme: useSettings.getState().ownTheme };
    try {
      const res = await api.importProfile({
        profile: parsed,
        mode: importMode,
        allowCustomWidgets,
        allowCssSkins,
      });
      applyServerSettings(res.settings, res.ownTheme);
      if (!res.ownTheme) void syncOwnTheme();
      setUndoSnapshot(snapshot);
      setParsed(null);
      const notes: string[] = [];
      if (res.skippedRefs > 0) notes.push(t('{n} nicht verfügbare Verknüpfungen übersprungen', { n: res.skippedRefs }));
      if (res.strippedCustomWidgets > 0) notes.push(t('{n} Code-Widgets aus Sicherheitsgründen entfernt', { n: res.strippedCustomWidgets }));
      if (res.sanitizedSkins > 0) notes.push(t('{n} CSS-Skins bereinigt', { n: res.sanitizedSkins }));
      toast(notes.length ? `${t('Profil importiert')} (${notes.join(' · ')})` : t('Profil importiert'), 'success', 8000);
    } catch (e) {
      toastError(e);
    } finally {
      setImporting(false);
    }
  };

  const undoImport = async () => {
    if (!undoSnapshot) return;
    const { settings: snap, ownTheme: snapOwn } = undoSnapshot;
    try {
      const restored = await api.updateUserSettings({
        appearance: { ...snap.appearance, ...(snapOwn.appTheme ? {} : { appTheme: 'server' as const }) },
        css: snap.css,
        editor: snap.editor,
        overview: snap.overview,
        spotlight: snap.spotlight,
        navigation: snap.navigation,
        galaxy: snap.galaxy,
        wordStats: snap.wordStats,
        locale: snap.locale,
        hotkeys: snap.hotkeys,
        home: snap.home as any,
      });
      // The flags first, so the restored settings apply with them; then the server's word (and the device cache, R5-R29).
      applyServerSettings(restored, snapOwn);
      void syncOwnTheme();
      setUndoSnapshot(null);
      toast(t('Import rückgängig gemacht'), 'success');
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="profile-transfer">
      <div className="profile-transfer-card">
        <h4>{t('Konfiguration exportieren')}</h4>
        <p className="hint">{t('Exportiert ausgewählte Einstellungen als vault-profile.v1.json – garantiert ohne Passwörter, Tokens, Sessions oder KI-System-Prompts.')}</p>
        <div className="profile-transfer-checks">
          {MODULE_OPTIONS.map((m) => (
            <label key={m.id} className="checkbox">
              <input type="checkbox" checked={exportMods.has(m.id)} onChange={() => toggleMod(m.id)} />
              <span>{m.label()}</span>
            </label>
          ))}
          <label className="checkbox">
            <input type="checkbox" checked={includePersonal} onChange={(e) => setIncludePersonal(e.target.checked)} />
            <span>{t('Persönliche Tage & Ortsangaben einschließen (Standard: anonymisiert)')}</span>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={includeCustom} onChange={(e) => setIncludeCustom(e.target.checked)} />
            <span>{t('Eigene Code-Widgets (HTML/JS) einschließen')}</span>
          </label>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button type="button" className="btn primary small" disabled={exporting || !exportMods.size} onClick={() => void doExport()}>
            <Download size={14} /> {t('Profil herunterladen (.json)')}
          </button>
        </div>
      </div>

      <div className="profile-transfer-card">
        <h4>{t('Konfiguration importieren')}</h4>
        <p className="hint">{t('Max. 256 KB · Strikt geprüftes Schema · Fremde Vault-IDs werden automatisch übersprungen.')}</p>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            void onFilePick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
          <button type="button" className="btn small" onClick={() => fileInput.current?.click()}>
            <Upload size={14} /> {t('Profil-Datei wählen …')}
          </button>
          {undoSnapshot && (
            <button type="button" className="btn ghost small" onClick={() => void undoImport()}>
              <RotateCcw size={14} /> {t('Letzten Import rückgängig machen')}
            </button>
          )}
        </div>

        {parsed && (
          <div className="profile-import-preview">
            <div className="profile-import-meta">
              <strong>{t('Vorschau')}</strong>
              <span className="faint">
                {' '}
                · v{parsed.version}
                {parsed.sourceServerName ? ` · ${parsed.sourceServerName}` : ''}
                {' · '}
                {Object.keys(parsed.modules).join(', ')}
              </span>
            </div>
            {(hasCustomWidgets || cssSkinCount > 0) && (
              <div className="profile-import-warn" role="alert">
                <AlertTriangle size={15} />
                <span>
                  {t('Dieses Profil enthält {skins} CSS-Skin(s) und {code}. Importiere nur Dateien aus vertrauenswürdigen Quellen.', {
                    skins: cssSkinCount,
                    code: hasCustomWidgets ? t('eigene Code-Widgets') : t('keine Code-Widgets'),
                  })}
                </span>
              </div>
            )}
            <div className="profile-transfer-checks">
              <label className="checkbox">
                <input type="radio" name="impMode" checked={importMode === 'merge'} onChange={() => setImportMode('merge')} />
                <span>{t('Zusammenführen (bestehende Spaces & Skins behalten)')}</span>
              </label>
              <label className="checkbox">
                <input type="radio" name="impMode" checked={importMode === 'replace'} onChange={() => setImportMode('replace')} />
                <span>{t('Ausgewählte Module ersetzen')}</span>
              </label>
              {cssSkinCount > 0 && (
                <label className="checkbox">
                  <input type="checkbox" checked={allowCssSkins} onChange={(e) => setAllowCssSkins(e.target.checked)} />
                  <span>{t('CSS-Skins mit importieren (werden automatisch bereinigt)')}</span>
                </label>
              )}
              {hasCustomWidgets && (
                <label className="checkbox">
                  <input type="checkbox" checked={allowCustomWidgets} onChange={(e) => setAllowCustomWidgets(e.target.checked)} />
                  <span>{t('Eigene HTML/JS-Code-Widgets zulassen (können Daten ins Internet senden, nur bei vertrauenswürdiger Quelle)')}</span>
                </label>
              )}
            </div>
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              <button type="button" className="btn primary small" disabled={importing} onClick={() => void doImport()}>
                {importing ? t('Importiere …') : t('Jetzt importieren')}
              </button>
              <button type="button" className="btn ghost small" onClick={() => setParsed(null)}>
                {t('Abbrechen')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
