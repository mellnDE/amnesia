import { useEffect, useState } from 'react';
import { Target } from 'lucide-react';
import { t, type AiScheduleToolCatalog } from '@vault/shared';
import { api } from '../../lib/connection';
import { updateSettings, useSettings } from '../../lib/settings';
import { Modal } from '../../components/ui';
import { GOAL_TOOL_PRESETS, goalPresetKeys, goalPresetLabel, goalPresetOf } from './queue-goal';
import { toolKeyLabel, toolKindText, toolKindTone } from './schedules/schedule-text';
import { useAi, type GoalStart } from './store';

/** The catalog of tools that ask first (shared by the start dialog and the goal bar), loaded once per mount. */
export function useGoalToolCatalog(): AiScheduleToolCatalog | null {
  const [catalog, setCatalog] = useState<AiScheduleToolCatalog | null>(null);
  useEffect(() => {
    let live = true;
    api.aiGoalTools().then(
      (c) => live && setCatalog(c),
      () => live && setCatalog({ tools: [], always: [] }),
    );
    return () => {
      live = false;
    };
  }, []);
  return catalog;
}

/**
 * The tools a goal may run without asking (2.24, V9; 2.28 B2 with quick choices): ticked ones run in this goal's rounds
 * without the approval card, the rest ask as usual. Used before the start and in the goal bar.
 */
export function GoalToolPicker({ value, onChange, catalog }: { value: string[]; onChange: (keys: string[]) => void; catalog: AiScheduleToolCatalog | null }) {
  if (!catalog) return <div className="ai-goal-tools faint">{t('Lädt …')}</div>;
  const listed = new Set(catalog.tools.map((x) => x.key));
  const rows = [...catalog.tools.map((x) => ({ key: x.key, label: toolKeyLabel(x.key, undefined, x.sourceName), sub: x.tool, kind: x.kind })), ...value.filter((k) => !listed.has(k)).map((k) => ({ key: k, label: toolKeyLabel(k), sub: '', kind: null }))];
  const preset = goalPresetOf(catalog.tools, value);
  return (
    <div className="ai-goal-tools">
      <div className="segmented ai-goal-presets" role="group" aria-label={t('Schnellwahl')}>
        {GOAL_TOOL_PRESETS.map((p) => (
          <button key={p} type="button" className={preset === p ? 'active' : ''} aria-pressed={preset === p} onClick={() => onChange(goalPresetKeys(catalog.tools, p))}>
            {goalPresetLabel(p)}
          </button>
        ))}
      </div>
      <p className="setting-desc">{t('Angehakte Werkzeuge laufen in den Runden dieses Ziels ohne Rückfrage; das gilt nur für dieses Ziel und endet mit ihm. Alle anderen fragen wie gewohnt.')}</p>
      {rows.length ? (
        <div className="ai-task-tools">
          {rows.map((r) => (
            <label key={r.key} className="ai-task-tool">
              <input type="checkbox" checked={value.includes(r.key)} onChange={(e) => onChange(e.target.checked ? [...value, r.key] : value.filter((k) => k !== r.key))} />
              <span className="ai-task-tool-text">
                <b>{r.label}</b>
                {r.sub && <span>{r.sub}</span>}
              </span>
              {r.kind && <span className={`iu-badge ${toolKindTone(r.kind)}`}>{toolKindText(r.kind)}</span>}
            </label>
          ))}
        </div>
      ) : (
        <p className="setting-desc">{t('Keine Werkzeuge, die fragen.')}</p>
      )}
    </div>
  );
}

/**
 * Before a goal starts (2.28, B2): the goal, its rounds and the tools allowed beforehand – so the first round does not
 * stop at an approval card. The tools chosen are offered again next time (`ai.goalTools`).
 */
export function GoalStartDialog({ goal: initial, onStart, onClose }: { goal: string; onStart: (goal: string, start: GoalStart) => void; onClose: () => void }) {
  const ai = useSettings((s) => s.settings.ai);
  const cap = useAi((s) => s.config?.automation?.maxGoalTurns ?? 30);
  const catalog = useGoalToolCatalog();
  const [goal, setGoal] = useState(initial);
  const [turns, setTurns] = useState(Math.min(ai.goalTurns ?? 10, cap));
  const [tools, setTools] = useState<string[] | null>(null);
  // The last choice, without keys the catalog no longer has (a removed MCP server, a tool switched off).
  useEffect(() => {
    if (catalog && tools === null) setTools((ai.goalTools ?? []).filter((k) => catalog.tools.some((x) => x.key === k)));
  }, [catalog, tools, ai.goalTools]);
  const start = () => {
    const text = goal.trim();
    if (!text) return;
    const allowed = tools ?? [];
    updateSettings({ ai: { goalTools: allowed } });
    onStart(text, { maxTurns: turns, allowedTools: allowed });
  };
  return (
    <Modal
      title={t('Ziel starten')}
      onClose={onClose}
      className="ai-goal-start"
      footer={
        <>
          <span className="setting-desc">{t('Tipp: „/goal! …“ startet sofort mit dieser Auswahl.')}</span>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button type="button" className="btn primary" disabled={!goal.trim() || tools === null} onClick={start}>
            <Target size={14} aria-hidden />
            {t('Starten')}
          </button>
        </>
      }
    >
      <div className="modal-body ai-goal-start-body">
        <div className="field">
          <label htmlFor="goal-start-text">{t('Ziel')}</label>
          <textarea
            id="goal-start-text"
            className="input"
            value={goal}
            rows={3}
            autoFocus
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                start();
              }
            }}
          />
        </div>
        <div className="field ai-goal-start-turns">
          <label htmlFor="goal-start-turns">{t('Höchstens Runden')}</label>
          <input id="goal-start-turns" className="input" type="number" min={1} max={cap} value={turns} onChange={(e) => setTurns(Math.max(1, Math.min(cap, Number(e.target.value) || 1)))} />
          <small className="setting-desc">{t('Eine Runde ist eine selbstständige Antwort der KI; nach jeder prüft ein Prüfer, ob das Ziel erreicht ist.')}</small>
        </div>
        <div className="field">
          <label>{t('Ohne Rückfrage erlauben')}</label>
          <GoalToolPicker value={tools ?? []} onChange={setTools} catalog={catalog} />
        </div>
      </div>
    </Modal>
  );
}
