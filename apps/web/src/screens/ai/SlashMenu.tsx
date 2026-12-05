import { useEffect, useRef } from 'react';
import { Pause, Play, Plug, Sparkles, Target, X, GraduationCap } from 'lucide-react';
import { t, type AiSkillDTO } from '@vault/shared';

/**
 * The /-menu of the chat input (2.14, variant "grouped" chosen by the user): skills and the prompts of MCP servers,
 * in groups; the marked entry shows its description. Typing filters, ↑/↓ move, Enter or Tab take it, Esc closes.
 */

export interface SlashItem {
  /** `command` (2.22): a command of the input itself (/goal …), group "Befehle", always first. */
  kind: 'skill' | 'prompt' | 'command';
  /** Skill id, `<server id>/<prompt name>`, or the command ("goal", "goal pause", …). */
  id: string;
  name: string;
  description: string;
  /** Heading of its group ("Skills", "MCP · GitHub"). */
  group: string;
  /** Small note at the end ("global"). */
  badge?: string;
}

/** Entries matching what follows the slash: names that start with it first, then those containing it. */
export function slashItems(skills: AiSkillDTO[], query: string, extra: SlashItem[] = [], commands: SlashItem[] = []): SlashItem[] {
  const q = query.trim().toLowerCase();
  const all: SlashItem[] = [
    ...commands,
    ...skills.filter((s) => s.active).map((s) => ({ kind: 'skill' as const, id: s.id, name: s.name, description: s.description, group: t('Skills'), ...(s.scope === 'global' ? { badge: t('global') } : {}) })),
    ...extra,
  ];
  const rank = (i: SlashItem) => (i.name.toLowerCase().startsWith(q) ? 0 : i.name.toLowerCase().includes(q) ? 1 : i.description.toLowerCase().includes(q) ? 2 : 3);
  const groups = [...new Set(all.map((i) => i.group))];
  return all
    .filter((i) => !q || rank(i) < 3)
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || (a.kind === 'command' && b.kind === 'command' ? all.indexOf(a) - all.indexOf(b) : rank(a) - rank(b) || a.name.localeCompare(b.name)));
}

export function SlashMenu({ items, sel, query, hasAny, onPick, onHover }: { items: SlashItem[]; sel: number; query: string; hasAny: boolean; onPick: (i: SlashItem) => void; onHover: (i: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const q = query.toLowerCase();
  const mark = (name: string) => {
    const at = q ? name.toLowerCase().indexOf(q) : -1;
    return at < 0 ? (
      name
    ) : (
      <>
        {name.slice(0, at)}
        <b>{name.slice(at, at + q.length)}</b>
        {name.slice(at + q.length)}
      </>
    );
  };
  return (
    <div ref={list} className="ai-slash" id="ai-slash-menu" role="listbox" aria-label={t('Befehle')}>
      {items.length === 0 ? (
        <div className="ai-slash-empty">{hasAny ? t('Nichts passt zu „/{q}“', { q: query }) : t('Noch keine Skills – importiere welche unter Einstellungen → Ask AI → Werkzeuge & Skills.')}</div>
      ) : (
        items.map((item, i) => (
          <div key={`${item.kind}:${item.id}`}>
            {(i === 0 || items[i - 1].group !== item.group) && <div className="ai-slash-group">{item.group}</div>}
            <div
              id={`ai-slash-${i}`}
              role="option"
              aria-selected={i === sel}
              className={`ai-slash-item ${i === sel ? 'is-selected' : ''}`}
              onMouseEnter={() => onHover(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(item);
              }}
            >
              {item.kind === 'command' ? <CommandIcon id={item.id} /> : item.kind === 'skill' ? <Sparkles size={15} /> : <Plug size={15} />}
              <div className="ai-slash-text">
                <div className="ai-slash-name">/{mark(item.name)}</div>
                {i === sel && item.description && <div className="ai-slash-desc">{item.description}</div>}
              </div>
              {item.badge && <span className="ai-slash-badge">{item.badge}</span>}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

/** The commands of the input (2.22): /goal sets a goal; pause, resume and clear act on the chat's goal. */
export function goalCommands(goal: { status: string } | null | undefined): SlashItem[] {
  const group = t('Befehle');
  return [
    { kind: 'command', id: 'goal', name: 'goal', description: t('Ziel setzen: Die KI arbeitet in Runden selbstständig weiter, bis es erreicht ist.'), group },
    ...(goal?.status === 'active' ? [{ kind: 'command' as const, id: 'goal pause', name: 'goal pause', description: t('Ziel pausieren'), group }] : []),
    ...(goal && goal.status !== 'active' && goal.status !== 'done' ? [{ kind: 'command' as const, id: 'goal resume', name: 'goal resume', description: t('Ziel fortsetzen'), group }] : []),
    ...(goal ? [{ kind: 'command' as const, id: 'goal clear', name: 'goal clear', description: t('Ziel beenden oder ausblenden'), group }] : []),
  ];
}

function CommandIcon({ id }: { id: string }) {
  if (id === 'goal pause') return <Pause size={15} />;
  if (id === 'goal resume') return <Play size={15} />;
  if (id === 'goal clear') return <X size={15} />;
  if (id === 'kurs') return <GraduationCap size={15} />;
  return <Target size={15} />;
}
