import { useEffect, useState } from 'react';
import { CalendarClock, Check } from 'lucide-react';
import { parseToolKey, scheduleToolKind, t, tn, type AiPendingApproval, type AiScheduleCard, type AiToolDecision, type VaultDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { fillNodes } from '../../../components/fill-nodes';
import { effectiveTz } from './schedule-logic';
import { toolKeyLabel, toolKindText, toolKindTone, triggerText, scopeText } from './schedule-text';

/** Vault names for the card (once per page load; a card without them shows ids as "?"). */
let vaultCache: Promise<VaultDTO[]> | null = null;
function useVaultNames(): (id: string) => string | undefined {
  const [vaults, setVaults] = useState<VaultDTO[]>([]);
  useEffect(() => {
    let alive = true;
    vaultCache ??= api.vaults().catch(() => {
      vaultCache = null;
      return [];
    });
    void vaultCache.then((v) => alive && setVaults(v));
    return () => {
      alive = false;
    };
  }, []);
  return (id) => vaults.find((v) => v.id === id)?.name;
}

/** Where the runs' answers go, in words. */
const targetText = (card: AiScheduleCard) => (card.target === 'same' ? t('immer derselbe Chat') : t('neuer Chat je Lauf'));

/**
 * The approval card of `schedule_task` (2.22, preview section 7): the AI wants to set up a task that runs without the
 * user. Shows name, trigger, where the answers go, the prompt and the tools it would like to use without asking – they
 * are NOT allowed by "Anlegen" (the task starts without any); the user ticks them on the task's page. Shown by
 * `ApprovalCard` (Message.tsx) in place of its own body.
 */
export function ScheduleApprovalBody({ pending, busy, onDecide }: { pending: AiPendingApproval & { schedule: AiScheduleCard }; busy: boolean; onDecide: (d: AiToolDecision) => void }) {
  const card = pending.schedule;
  const vaultName = useVaultNames();
  const tz = card.trigger.kind !== 'note' ? card.trigger.tz || effectiveTz() : null;
  const wanted = [...new Set(card.wantedTools)];
  return (
    <div className="ai-approval ai-task-approval" role="group" aria-label={t('Freigabe für {tool}', { tool: pending.tool })}>
      <div className="ai-approval-head">
        <CalendarClock size={16} />
        <span className="ai-approval-tool">{t('Aufgabe anlegen')}</span>
        <span className="ai-approval-source">{t('Geplante Aufgaben')}</span>
      </div>
      <div className="ai-approval-what">{t('Möchte eine Aufgabe anlegen, die ohne dich läuft.')}</div>
      <dl className="ai-task-facts">
        <dt>{t('Name')}</dt>
        <dd>{card.name}</dd>
        <dt>{t('Auslöser')}</dt>
        <dd>{tz ? t('{trigger} ({tz})', { trigger: triggerText(card.trigger, vaultName), tz }) : triggerText(card.trigger, vaultName)}</dd>
        <dt>{t('Bereich')}</dt>
        <dd>{scopeText(card.scope, (id) => card.scopeVault ?? vaultName(id))}</dd>
        <dt>{t('Ergebnis')}</dt>
        <dd>{card.maxTurns > 1 ? t('{target} · höchstens {n} Runden', { target: targetText(card), n: card.maxTurns }) : targetText(card)}</dd>
      </dl>
      <div className="ai-task-prompt">{card.prompt}</div>
      {wanted.length > 0 && (
        <>
          <div className="ai-task-label">{tn(wanted.length, 'Gewünschtes Werkzeug ohne Nachfrage', 'Gewünschte Werkzeuge ohne Nachfrage')}</div>
          <div className="ai-task-tools">
            {wanted.map((key) => {
              const kind = scheduleToolKind(key);
              return (
                <div key={key} className="ai-task-tool">
                  <span className="ai-task-tool-text">
                    <b>{toolKeyLabel(key, vaultName)}</b>
                    <span>{parseToolKey(key).tool}</span>
                  </span>
                  <span className={`iu-badge ${toolKindTone(kind)}`}>{toolKindText(kind)}</span>
                </div>
              );
            })}
          </div>
          <p className="setting-desc ai-task-wanted-hint">{t('„Anlegen“ erlaubt noch kein Werkzeug. Was die Aufgabe ohne dich benutzen darf, hakst du auf ihrer Seite an.')}</p>
        </>
      )}
      <div className="ai-approval-actions">
        <button className="btn primary small" disabled={busy} onClick={() => onDecide('allow')}>
          <Check size={14} /> {t('Anlegen')}
        </button>
        <button className="btn small" disabled={busy} onClick={() => onDecide('deny')}>
          {t('Ablehnen')}
        </button>
        <span className="hint">
          {fillNodes(t('Später änderbar unter {page}.'), {
            page: (
              <button type="button" className="link-btn" onClick={() => navigate({ name: 'ai', chatId: null, tasks: true })}>
                {t('Geplante Aufgaben')}
              </button>
            ),
          })}
        </span>
      </div>
    </div>
  );
}
