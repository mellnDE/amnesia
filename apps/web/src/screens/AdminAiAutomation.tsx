import { useEffect, useState } from 'react';
import { ArrowRight, CalendarClock } from 'lucide-react';
import { AI_GOAL_TURNS_MAX, t, tn, type AiServerSettings } from '@vault/shared';
import { NumberSetting, SettingsHeading, ToggleSetting } from '../components/settings-ui';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';

type SetSettings = (patch: { automation?: Partial<AiServerSettings['automation']> }) => Promise<boolean>;

/**
 * Administration → KI → Geplante Aufgaben (2.22, preview section 9; its own page by the user's choice): scheduled tasks
 * and goals (/goal) on or off, and their limits per user. Off, users do not see them; stored tasks rest.
 */
export function AdminAiAutomation({ settings, setSettings }: { settings: AiServerSettings; setSettings: SetSettings }) {
  const a = settings.automation;
  return (
    <>
      <SettingsHeading>{t('Geplante Aufgaben')}</SettingsHeading>
      <ToggleSetting
        name={t('Geplante Aufgaben')}
        desc={t('Benutzer lassen die KI zu festen Zeiten, bei neuen oder geänderten Notizen und bei fälligen Aufgaben arbeiten, mit ihren eigenen Rechten. Ausgeschaltet sehen Benutzer die Seite nicht; vorhandene Aufgaben ruhen.')}
        checked={a.schedules}
        onChange={(schedules) => void setSettings({ automation: { schedules } })}
      />
      <NumberSetting name={t('Höchstens Aufgaben je Nutzer')} value={a.maxSchedulesPerUser} min={1} max={500} onChange={(maxSchedulesPerUser) => void setSettings({ automation: { maxSchedulesPerUser } })} />
      <NumberSetting
        name={t('Höchstens Läufe je Stunde')}
        desc={t('Je Benutzer, über alle seine Aufgaben. Weitere Läufe werden übersprungen und im Verlauf vermerkt.')}
        value={a.maxRunsPerHour}
        min={1}
        max={1000}
        onChange={(maxRunsPerHour) => void setSettings({ automation: { maxRunsPerHour } })}
      />
      <p className="setting-desc">{t('Gleichzeitige Läufe zählen zu „Gleichzeitige Antworten pro Benutzer“ (Allgemein). Ohne Nachfrage dürfen Läufe nur Werkzeuge, die der Benutzer je Aufgabe erlaubt hat und die unter „Werkzeuge & Erweiterungen“ an sind.')}</p>
      <OverviewBox />

      <SettingsHeading>{t('Ziele mit /goal')}</SettingsHeading>
      <ToggleSetting
        name={t('Ziele')}
        desc={t('Mit /goal arbeitet die KI in Runden selbstständig an einem Ziel weiter, bis sie es erreicht hat oder nicht weiterkommt. Ausgeschaltet gibt es /goal nicht.')}
        checked={a.goals}
        onChange={(goals) => void setSettings({ automation: { goals } })}
      />
      <NumberSetting
        name={t('Höchstens Runden')}
        desc={t('Obergrenze für die Runden eines Ziels und eines Laufs einer geplanten Aufgabe; Benutzer wählen ihr Budget darunter.')}
        value={a.maxGoalTurns}
        min={1}
        max={AI_GOAL_TURNS_MAX}
        onChange={(maxGoalTurns) => void setSettings({ automation: { maxGoalTurns } })}
      />
    </>
  );
}

/** 2.25 (E7): the overview of every user's tasks moved to Protokoll › Geplante Aufgaben; here a short state and the way there. */
function OverviewBox() {
  const [c, setC] = useState<{ all: number; running: number; problems: number } | null>(null);
  useEffect(() => {
    api.adminSchedules().then(
      (r) => setC({ all: r.counts.all, running: r.schedules.filter((s) => s.status === 'running').length, problems: r.counts.problems }),
      () => undefined,
    );
  }, []);
  return (
    <div className="pl-moved">
      <CalendarClock size={18} aria-hidden="true" />
      <div className="flex-fill">
        <b>{t('Alle Aufgaben aller Benutzer')}</b>
        {c && (
          <div className="hint">
            {[tn(c.all, '{n} Aufgabe', '{n} Aufgaben'), tn(c.running, '{n} läuft', '{n} laufen'), tn(c.problems, '{n} mit Problemen', '{n} mit Problemen')].join(' · ')}
          </div>
        )}
      </div>
      <button type="button" className="btn small" onClick={() => navigate({ name: 'admin', tab: 'protokoll', page: 'aufgaben' })}>
        {t('Übersicht im Protokoll')} <ArrowRight size={14} />
      </button>
    </div>
  );
}
