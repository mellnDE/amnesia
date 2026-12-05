import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { OCR_LANGUAGES_RE, t, type AiModelDTO, type OcrEngine, type OcrStatusDTO, type ServerSettings } from '@vault/shared';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { confirm } from '../components/ui';
import { SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, TextSetting } from '../components/settings-ui';

/**
 * Administration › Server › "Text in Bildern" (2.30, D): the engine (off, Tesseract on the server – the default – or a
 * vision model of Ask AI), Tesseract's languages, the vision model, and how far the recognition is.
 */
export function OcrSettings({ settings, save }: { settings: ServerSettings; save: (patch: Partial<ServerSettings>) => Promise<boolean> }) {
  const [status, setStatus] = useState<OcrStatusDTO | null>(null);
  const [models, setModels] = useState<AiModelDTO[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.ocrStatus().then((s) => live && setStatus(s), () => undefined);
    void load();
    // The recognition runs in the background: the numbers follow while the page is open.
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [settings.ocrEngine, settings.ocrLanguages, settings.ocrVisionModelId]);
  useEffect(() => {
    if (settings.ocrEngine !== 'vision' || models) return;
    api.aiAdmin().then((r) => setModels(r.models.filter((m) => m.enabled && m.vision)), () => setModels([]));
  }, [settings.ocrEngine, models]);

  const reset = async () => {
    if (!(await confirm({ title: t('Alle Bilder neu erkennen?'), message: t('Der erkannte Text aller Bilder wird verworfen und nach und nach neu gelesen.'), okLabel: t('Neu erkennen') }))) return;
    api.ocrReset().then(setStatus, toastError);
  };
  const progress = status && status.total > 0 ? t('{done} von {total} Bildern erkannt', { done: status.done, total: status.total }) + (status.failed ? ` · ${t('{n} nicht lesbar', { n: status.failed })}` : '') : t('Noch keine Bilder in den Vaults');

  return (
    <>
      <SettingsHeading>{t('Text in Bildern')}</SettingsHeading>
      <SegmentedSetting<OcrEngine>
        name={t('Texterkennung')}
        desc={t('Die Suche findet Text auf Bildern in den Vaults (Fotos von Zetteln, Screenshots). Tesseract läuft auf dem Server; ein Vision-Modell von Ask AI liest genauer, kostet aber Rechenzeit bzw. Tokens.')}
        value={settings.ocrEngine}
        options={[
          { value: 'off', label: t('Aus') },
          { value: 'tesseract', label: t('Tesseract') },
          { value: 'vision', label: t('Vision-Modell') },
        ]}
        onChange={(ocrEngine) => void save({ ocrEngine })}
      />
      {settings.ocrEngine === 'tesseract' && (
        <TextSetting
          name={t('Sprachen')}
          desc={t('Tesseract-Sprachcodes mit „+“, z. B. deu+eng. Installiert: {list}', { list: status?.languages.length ? status.languages.join(', ') : '–' })}
          value={settings.ocrLanguages}
          validate={(v) => OCR_LANGUAGES_RE.test(v.trim())}
          maxLength={80}
          onChange={(v) => save({ ocrLanguages: v.trim() })}
        />
      )}
      {settings.ocrEngine === 'vision' && (
        <SelectSetting
          name={t('Vision-Modell')}
          desc={t('Läuft mit deinem Zugriff auf das Modell und zählt für dich (Art „Texterkennung in Bildern“). Bei einem Cloud-Modell gehen die Bilder aller Vaults an dessen Anbieter.')}
          value={settings.ocrVisionModelId ?? ''}
          options={[['', models === null ? t('Lädt …') : models.length ? t('Bitte wählen') : t('Kein Modell, das Bilder sieht')], ...(models ?? []).map((m) => [m.id, `${m.displayName} · ${m.connectionName}`] as [string, string])]}
          onChange={(id) => void save({ ocrVisionModelId: id || null })}
        />
      )}
      {settings.ocrEngine !== 'off' && (
        <SettingItem
          name={t('Stand')}
          desc={
            <span role="status">
              {status === null ? t('Lädt …') : !status.available ? (status.reason ?? t('Nicht verfügbar')) : progress}
              {status?.paused ? ` · ${t('Pausiert bis {time}: {reason}', { time: new Date(status.paused.until).toLocaleTimeString(), reason: status.paused.reason })}` : ''}
              {status?.running ? ` · ${t('läuft')}` : ''}
            </span>
          }
        >
          <button type="button" className="btn small" onClick={() => void reset()} disabled={!status?.available}>
            <RefreshCw size={14} /> {t('Neu erkennen')}
          </button>
        </SettingItem>
      )}
    </>
  );
}
