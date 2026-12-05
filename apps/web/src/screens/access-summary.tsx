import { Bot, CircleCheck, Wrench } from 'lucide-react';
import { AI_TOOL_FAMILIES, AI_TOOL_FAMILY_LABELS, locale, type Capability, type EffectiveAccessDTO, type EffectiveModelDTO, t } from '@vault/shared';

const quoted = (names: string[]) => names.map((n) => `„${n}“`).join(', ');

/**
 * Where a right comes from (2.25, user dialog variant A): green "wirksam …" with its origin, or "nicht vergeben".
 * `adminOnly`: the right is given only per person (never through a group).
 */
export function CapabilitySource({ access, cap, adminOnly }: { access: EffectiveAccessDTO; cap: Capability; adminOnly?: boolean }) {
  const c = access.capabilities.find((x) => x.cap === cap);
  if (access.isAdmin) return <span className="eff-src is-on">{t('wirksam als Administrator')}</span>;
  if (!c || !c.effective) {
    return (
      <>
        <span className="eff-src">{t('nicht vergeben')}</span>
        {adminOnly && (
          <>
            {' '}
            <span className="eff-src">{t('· nur persönlich')}</span>
          </>
        )}
      </>
    );
  }
  const text = c.personal && c.groups.length ? t('wirksam · persönlich und über {groups}', { groups: quoted(c.groups) }) : c.personal ? t('wirksam · persönlich') : t('wirksam über {groups}', { groups: quoted(c.groups) });
  return (
    <span className="eff-src is-on">
      <CircleCheck size={12} /> {text}
    </span>
  );
}

/** Tools and models through the groups, two lines (user dialog and own account, read only). */
export function AiAccessRows({ access }: { access: EffectiveAccessDTO }) {
  const allowed = access.tools.allowed;
  const blocked = allowed ? AI_TOOL_FAMILIES.filter((f) => !allowed.includes(f)) : [];
  const names = (list: readonly (typeof AI_TOOL_FAMILIES)[number][]) => list.map((f) => t(AI_TOOL_FAMILY_LABELS[f].name)).join(', ');
  const tools = !blocked.length
    ? t('alle, die der Admin erlaubt')
    : blocked.length === AI_TOOL_FAMILIES.length
      ? t('keine')
      : blocked.length <= 5
        ? t('alle außer {names}', { names: names(blocked) })
        : t('nur {names}', { names: names(AI_TOOL_FAMILIES.filter((f) => !blocked.includes(f))) });
  const m = access.models;
  const models = m.total === 0 ? t('keine eingeschaltet') : m.usable === m.total ? t('alle {n}', { n: m.total }) : m.missing.length ? t('{usable} von {total}, ohne {names}', { usable: m.usable, total: m.total, names: m.missing.slice(0, 3).join(', ') + (m.missing.length > 3 ? ' …' : '') }) : t('{usable} von {total}', { usable: m.usable, total: m.total });
  return (
    <div className="eff-ai">
      <div className="eff-ai-row">
        <Wrench size={14} />
        <span>
          <b>{t('Werkzeuge')}</b> {tools}
        </span>
        {access.tools.groups.length > 0 && <span className="eff-from">{t('über {groups}', { groups: quoted(access.tools.groups) })}</span>}
      </div>
      <div className="eff-ai-row">
        <Bot size={14} />
        <span>
          <b>{t('Modelle')}</b> {models}
        </span>
        {m.groups.length > 0 && <span className="eff-from">{t('über {groups}', { groups: quoted(m.groups) })}</span>}
      </div>
      {m.list && m.list.length > 0 && <EffectiveModels list={m.list} />}
    </div>
  );
}

/** Where a model comes from (2.25.1). */
function modelSource(m: EffectiveModelDTO): string {
  if (!m.usable) return m.blocked === 'connection' ? t('nicht freigegeben (Verbindung)') : m.blocked === 'both' ? t('nicht freigegeben (Modell und Verbindung)') : t('nicht freigegeben');
  if (m.source === 'all') return t('für alle');
  if (m.source === 'personal') return t('persönlich');
  if (m.source === 'personal+group') return t('persönlich und über {groups}', { groups: quoted(m.groups) });
  return t('über {groups}', { groups: quoted(m.groups) });
}

/** Each enabled model with its origin: for all, personally, through groups – or why not (2.25.1, user dialog). */
function EffectiveModels({ list }: { list: EffectiveModelDTO[] }) {
  return (
    <details className="eff-models">
      <summary>{t('Modelle im Einzelnen')}</summary>
      <ul>
        {list.map((m) => (
          <li key={m.id} className={m.usable ? 'is-on' : 'is-off'} data-model={m.name}>
            <span className="eff-model-name">{m.name}</span> <span className="faint">{m.provider}</span> <span className={`eff-src ${m.usable ? 'is-on' : ''}`}>{modelSource(m)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** "2 048 MB über „Familie“" – the quota that applies without the personal value. */
export function quotaText(mb: number, groups: string[]): string {
  if (!mb) return t('unbegrenzt');
  const n = `${mb.toLocaleString(locale())} MB`;
  return groups.length ? t('{n} über {groups}', { n, groups: quoted(groups) }) : t('{n} (Serverwert)', { n });
}
