import { useState } from 'react';
import { BellRing } from 'lucide-react';
import { NOTIFICATION_KINDS, NOTIFY_KIND_DEFAULTS, IMPORTANT_KINDS, t, type NotificationKind } from '@vault/shared';
import { SegmentedSetting, SettingItem, SettingsHeading, Toggle, ToggleSetting } from '../components/settings-ui';
import { updateSettings, useSettings } from '../lib/settings';
import { askSystemPermission, showPopup } from '../lib/notifications';
import { useApp } from '../lib/store';

/** Names of the kinds in the settings (functions: `t` must run when shown). */
export const notifyKindLabel = (k: NotificationKind): string =>
  ({
    streak: t('Serie läuft ab'),
    'schedule.failed': t('Geplante Aufgabe fehlgeschlagen oder braucht dich'),
    'schedule.done': t('Geplante Aufgabe ausgeführt'),
    'schedule.paused': t('Aufgabe von einem Admin pausiert'),
    'vault.member': t('Zu einem Vault hinzugefügt'),
    'chat.done': t('Antwort fertig'),
    goal: t('Ziel (/goal) erreicht, pausiert oder wartet'),
    share: t('Mit dir geteilt'),
    quota: t('Speicher oder Bilder fast aufgebraucht'),
    course: t('Kurs abgeschlossen, neues Abzeichen'),
    'mcp.auth': t('MCP-Anmeldung abgelaufen'),
    admin: t('Hinweise für Admins'),
    module: t('Hinweise von Modulen'),
  })[k];

/** "Einstellungen › Benachrichtigungen" (2.32, E): popups, their time, the system's notice, each kind. */
export function NotificationsSection() {
  const s = useSettings((st) => st.settings.notifications);
  // Admin hints only reach admins: others do not see the row.
  const isAdmin = useApp((st) => !!st.user?.isAdmin);
  const [perm, setPerm] = useState<string>(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const kind = (k: NotificationKind) => ({ ...NOTIFY_KIND_DEFAULTS[k], ...(s.kinds?.[k] ?? {}) });
  const setKind = (k: NotificationKind, patch: Partial<{ list: boolean; popup: boolean }>) => updateSettings({ notifications: { kinds: { ...s.kinds, [k]: { ...kind(k), ...patch } } } });
  return (
    <div>
      <SettingsHeading>{t('Benachrichtigungen')}</SettingsHeading>
      <SegmentedSetting
        name={t('Popups')}
        desc={t('Kurze Meldungen oben rechts. „Nur wichtige“ zeigt nur Fehler und was auf dich wartet.')}
        value={s.popups}
        options={[
          { value: 'all', label: t('Alle') },
          { value: 'important', label: t('Nur wichtige') },
          { value: 'off', label: t('Aus') },
        ]}
        onChange={(popups) => updateSettings({ notifications: { popups } })}
      />
      <SegmentedSetting
        name={t('Anzeigedauer')}
        desc={t('Solange die Maus über einem Popup liegt, bleibt es stehen.')}
        value={s.duration}
        options={[
          { value: 5, label: t('{n} s', { n: 5 }) },
          { value: 8, label: t('{n} s', { n: 8 }) },
          { value: 15, label: t('{n} s', { n: 15 }) },
        ]}
        onChange={(duration) => updateSettings({ notifications: { duration } })}
      />
      <SettingItem name={t('Probe')} desc={t('Zeigt ein Popup, wie es mit diesen Einstellungen aussieht.')}>
        <button
          className="btn small"
          onClick={() =>
            showPopup({ id: `probe-${Date.now()}`, kind: 'chat.done', title: 'Antwort fertig in „{name}“', body: null, params: { name: t('Probe') }, link: null, createdAt: new Date().toISOString(), readAt: new Date().toISOString() })
          }
        >
          <BellRing size={14} /> {t('Popup zeigen')}
        </button>
      </SettingItem>
      <ToggleSetting
        name={t('System-Benachrichtigung')}
        desc={
          perm === 'unsupported'
            ? t('Dieser Browser kann keine System-Benachrichtigungen zeigen.')
            : perm === 'denied'
              ? t('Im Browser blockiert – in den Website-Einstellungen erlauben.')
              : t('Auch als Benachrichtigung des Systems, solange der Tab im Hintergrund ist.')
        }
        checked={s.system && perm === 'granted'}
        disabled={perm === 'unsupported' || perm === 'denied'}
        onChange={async (on) => {
          if (on) {
            const p = await askSystemPermission();
            setPerm(p);
            if (p !== 'granted') return;
          }
          updateSettings({ notifications: { system: on } });
        }}
      />
      <SettingsHeading>{t('Arten')}</SettingsHeading>
      <table className="notify-kinds">
        <thead>
          <tr>
            <th>{t('Art')}</th>
            <th>{t('Liste')}</th>
            <th>{t('Popup')}</th>
          </tr>
        </thead>
        <tbody>
          {NOTIFICATION_KINDS.filter((k) => k !== 'admin' || isAdmin).map((k) => (
            <tr key={k} data-kind={k}>
              <td>
                {notifyKindLabel(k)}
                {IMPORTANT_KINDS.includes(k) && <span className="notify-kind-tag">{t('wichtig')}</span>}
              </td>
              <td>
                <Toggle label={t('{kind} in der Liste', { kind: notifyKindLabel(k) })} checked={kind(k).list} onChange={(list) => setKind(k, { list })} />
              </td>
              <td>
                <Toggle label={t('{kind} als Popup', { kind: notifyKindLabel(k) })} checked={kind(k).popup} disabled={s.popups === 'off'} onChange={(popup) => setKind(k, { popup })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">{t('Geplante Aufgaben melden „ausgeführt“ nur, wenn bei der Aufgabe „Bei Abschluss benachrichtigen“ an ist.')}</p>
    </div>
  );
}
