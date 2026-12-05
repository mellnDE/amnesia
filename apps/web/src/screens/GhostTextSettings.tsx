import { ghostConsented, t, type AiClientConfig } from '@vault/shared';
import { SegmentedSetting, SettingItem, SettingsHeading, ToggleSetting } from '../components/settings-ui';
import { useState } from 'react';
import { forgetGhostConfig } from '../workspace/ghost-text';
import { flushSettings, updateSettings, useSettings } from '../lib/settings';

/** What the switch says: the text before the cursor goes to the model; a cloud model is named as such (B-19). */
export function ghostDescription(ghost: AiClientConfig['ghostText']): string {
  if (!ghost) return t('Für dich nicht verfügbar: Der Administrator hat sie nicht eingeschaltet, oder das Modell steht dir nicht zur Verfügung.');
  const how = t('Grauer Vorschlag nach kurzer Pause, Tab übernimmt, Esc verwirft.');
  if (ghost.local) return `${how} ${t('Der Text vor dem Cursor und der Notiztitel gehen dafür an das lokale Modell, nie bei geschützten Notizen.')}`;
  const plan = ghost.plan ? ` ${t('Läuft über ein Abo: Jede Tipp-Pause verbraucht automatisch dessen Kontingent.')}` : '';
  return `${how} ${t('Achtung: Der Text vor dem Cursor und der Notiztitel gehen bei jeder Tipp-Pause an den Dienst von {model}, außerhalb dieses Servers, und verbrauchen Kosten oder Abo-Kontingent. Nie bei geschützten Notizen.', { model: ghost.model })}${plan}`;
}

/** While the configuration loads nothing is known yet: only what the feature does, no "not available" (B-17). */
export const ghostHint = (config: AiClientConfig | null): string => (config ? ghostDescription(config.ghostText ?? null) : t('Grauer Vorschlag nach kurzer Pause, Tab übernimmt, Esc verwirft.'));

/**
 * Saves the consent and says whether the server took it. If not, the shown state goes back to what the server has: no
 * "withdrawn" that is not. The client's cached configuration is dropped either way.
 */
export async function saveGhostConsent(next: string): Promise<boolean> {
  const before = useSettings.getState().settings.editor.ghostCloudConsent;
  updateSettings({ editor: { ghostCloudConsent: next } });
  const ok = await flushSettings();
  if (!ok) useSettings.setState((s) => ({ settings: { ...s.settings, editor: { ...s.settings.editor, ghostCloudConsent: before } } }));
  forgetGhostConfig();
  return ok;
}

/**
 * Writing suggestions, a page of Einstellungen → Ask AI (B-17; the values stay in `settings.editor`): the personal
 * switch (off by default), the admin's model (shown, not chosen here) and the pause.
 */
export function GhostTextSettings({ config }: { config: AiClientConfig | null }) {
  const e = useSettings((s) => s.settings.editor);
  const ed = (patch: { ghostText?: boolean; ghostDelay?: 300 | 600 | 1000 }) => updateSettings({ editor: patch });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const consent = async (next: string) => {
    setSaving(true);
    setFailed(false);
    const ok = await saveGhostConsent(next);
    setSaving(false);
    setFailed(!ok);
  };
  const ghost = config?.ghostText ?? null;
  return (
    <div>
      <SettingsHeading>{t('Schreibvorschläge')}</SettingsHeading>
      <ToggleSetting
        name={t('Schreibvorschläge')}
        desc={ghostHint(config)}
        checked={e.ghostText && !!ghost}
        disabled={!ghost}
        onChange={(ghostText) => ed({ ghostText })}
      />
      {ghost && !ghost.local && (
        <SettingItem
          name={t('Zustimmung')}
          desc={
            ghostConsented(ghost, e.ghostCloudConsent)
              ? t('Du hast zugestimmt, dass dein Text an {recipient} geht. Ein anderes Modell oder eine andere Verbindung fragt erneut.', { recipient: ghost.recipient ?? ghost.model })
              : t('Noch keine Zustimmung: Es gibt keine Vorschläge, bis du zustimmst, dass dein Text an {recipient} geht. Das gilt auch, wenn der Schalter schon an ist.', { recipient: ghost.recipient ?? ghost.model })
          }
        >
          {ghostConsented(ghost, e.ghostCloudConsent) ? (
            <button type="button" className="btn small" disabled={saving} onClick={() => void consent('')}>
              {t('Zustimmung zurücknehmen')}
            </button>
          ) : (
            <button type="button" className="btn small primary" disabled={saving} onClick={() => void consent(ghost.consentKey ?? '')}>
              {t('Zustimmen')}
            </button>
          )}
        </SettingItem>
      )}
      {failed && <p className="setting-desc" role="alert">{t('Nicht gespeichert: Es bleibt beim bisherigen Stand. Bitte versuche es noch einmal.')}</p>}
      {ghost && (
        <SettingItem name={t('Modell')} desc={ghost.local ? t('Lokal; der Administrator wählt es aus.') : t('Nicht lokal; der Administrator wählt es aus.')}>
          <select className="input small" disabled aria-label={t('Modell')} value={ghost.model}>
            <option value={ghost.model}>{ghost.model}</option>
          </select>
        </SettingItem>
      )}
      {ghost && (
        <SegmentedSetting
          name={t('Pause bis zum Vorschlag')}
          value={e.ghostDelay}
          options={[
            { value: 300, label: t('300 ms') },
            { value: 600, label: t('600 ms') },
            { value: 1000, label: t('1 s') },
          ]}
          disabled={!e.ghostText}
          onChange={(ghostDelay) => ed({ ghostDelay })}
        />
      )}
    </div>
  );
}
