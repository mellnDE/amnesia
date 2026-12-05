import { useEffect, useState } from 'react';
import { t, type GroupDTO, type UserSummary } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { SegmentedSetting } from '../../components/settings-ui';

/**
 * Who may use something of the admin (a model, a global skill, an MCP server): everyone with Ask AI, or chosen users
 * and groups. Each click reports the whole new list, built from the props – the caller has to show a change at once
 * (local state or an optimistic update), so quick clicks build on each other (W-2).
 */
export function AccessFields({
  what,
  access,
  users,
  groups,
  onChange,
}: {
  /** "den Skill", "den Server" … */
  what: string;
  access: 'all' | 'restricted';
  users: string[];
  groups: string[];
  onChange: (patch: { access?: 'all' | 'restricted'; users?: string[]; groups?: string[] }) => void;
}) {
  const [people, setPeople] = useState<{ users: UserSummary[]; groups: GroupDTO[] } | null>(null);
  useEffect(() => {
    Promise.all([api.userDirectory(), api.adminGroups().catch(() => [] as GroupDTO[])])
      .then(([u, g]) => setPeople({ users: u, groups: g }))
      .catch(toastError);
  }, []);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  return (
    <>
      <SegmentedSetting
        name={t('Wer darf {what} verwenden?', { what })}
        desc={t('Zusätzlich braucht jeder Benutzer das Recht „Ask AI verwenden“.')}
        value={access}
        options={[
          { value: 'all', label: t('Alle mit Ask AI') },
          { value: 'restricted', label: t('Nur ausgewählte'), title: t('Nur ausgewählte Benutzer und Gruppen') },
        ]}
        onChange={(v) => onChange({ access: v })}
      />
      {access === 'restricted' && people && (
        <div className="ai-access">
          {people.groups.length > 0 && (
            <fieldset>
              <legend>{t('Gruppen')}</legend>
              {people.groups.map((g) => (
                <label key={g.id} className="checkbox">
                  <input type="checkbox" checked={groups.includes(g.id)} onChange={(e) => onChange({ groups: toggle(groups, g.id, e.target.checked) })} /> {g.name}
                </label>
              ))}
            </fieldset>
          )}
          <fieldset>
            <legend>{t('Benutzer')}</legend>
            {people.users.map((u) => (
              <label key={u.id} className="checkbox">
                <input type="checkbox" checked={users.includes(u.id)} onChange={(e) => onChange({ users: toggle(users, u.id, e.target.checked) })} /> {u.displayName} <span className="faint">@{u.username}</span>
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </>
  );
}
