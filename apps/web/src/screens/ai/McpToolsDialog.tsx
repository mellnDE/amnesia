import { useEffect, useState } from 'react';
import { t, type AiMcpApproval, type AiMcpToolInfo, type AiMcpToolPolicy } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { EmptyState, Modal } from '../../components/ui';
import { Segmented, Toggle } from '../../components/settings-ui';

const NAMES: Record<AiMcpApproval, string> = { auto: 'Ohne Rückfrage', ask: 'Fragen', never: 'Nie' };

/**
 * The tools of an MCP server with a switch and a rule each (2.14.0). `admin`: the rules for everyone; `own`: a
 * user's own server; `user`: a shared server – the user's own rules on top of the admin's (off, stricter, or
 * "without asking" where the admin does not forbid the tool).
 */
export function McpToolsDialog({
  server,
  mode,
  policy = {},
  onClose,
  onSaved,
}: {
  server: { id: string; name: string };
  mode: 'admin' | 'own' | 'user';
  /** The server's rules (admin, own). */
  policy?: Record<string, AiMcpToolPolicy>;
  onClose: () => void;
  onSaved?: (policy: Record<string, AiMcpToolPolicy>) => void;
}) {
  const [tools, setTools] = useState<AiMcpToolInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<Record<string, AiMcpToolPolicy>>(policy);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    const load =
      mode === 'admin'
        ? api.testAdminAiMcp(server.id).then((r) => (r.ok ? r.tools : Promise.reject(new Error(r.error ?? t('Keine Verbindung')))))
        : mode === 'own'
          ? api.testAiMcp(server.id).then((r) => (r.ok ? r.tools : Promise.reject(new Error(r.error ?? t('Keine Verbindung')))))
          : api.aiMcpUserTools(server.id);
    load
      .then((list) => {
        setTools(list);
        if (mode === 'user') setRules(Object.fromEntries(list.filter((x) => x.pref).map((x) => [x.name, x.pref!])));
      })
      .catch((e: Error) => setError(e.message));
  }, [server.id, mode]);

  const save = async (name: string, patch: AiMcpToolPolicy) => {
    const before = rules;
    const next = { ...rules, [name]: { ...rules[name], ...patch } };
    if (mode === 'user') {
      // "Standard" removes the user's rule.
      if (next[name].approval === undefined) delete next[name].approval;
      if (!next[name].off) delete next[name].off;
      if (!Object.keys(next[name]).length) delete next[name];
    }
    setRules(next);
    try {
      if (mode === 'user') await api.setAiMcpPrefs(server.id, next);
      else if (mode === 'admin') await api.updateAdminAiMcp(server.id, { policy: next });
      else await api.updateAiMcp(server.id, { policy: next });
      onSaved?.(next);
    } catch (e) {
      setRules(before);
      toastError(e);
    }
  };

  const shown = (tools ?? []).filter((x) => !filter || `${x.name} ${x.title ?? ''} ${x.description}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Modal title={t('Werkzeuge von „{name}“', { name: server.name })} onClose={onClose} className="ai-mcp-tools-dialog" wide footer={<button className="btn primary" onClick={onClose}>{t('Fertig')}</button>}>
      <div className="modal-body">
        <p className="setting-desc">
          {mode === 'user'
            ? t('Deine eigenen Regeln für diesen Server: Werkzeuge abschalten oder strenger machen. Was der Admin auf „Nie“ gestellt oder abgeschaltet hat, bleibt so.')
            : t('An bzw. aus und wann die KI fragen muss. Nur lesende Werkzeuge laufen von sich aus ohne Rückfrage.')}
        </p>
        {error ? (
          <p className="ai-error">{t('Fehler: {message}', { message: error })}</p>
        ) : !tools ? (
          <EmptyState compact title={t('Verbinde …')} />
        ) : tools.length === 0 ? (
          <EmptyState compact title={t('Der Server bietet keine Werkzeuge an.')} />
        ) : (
          <>
            {tools.length > 8 && <input className="input ai-mcp-tools-filter" placeholder={t('Werkzeuge filtern …')} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('Werkzeuge filtern')} />}
            <ul className="ai-mcp-tool-list">
              {shown.map((x) => {
                const own = rules[x.name] ?? {};
                const adminOff = mode === 'user' && x.off;
                const adminNever = mode === 'user' && x.approval === 'never';
                const on = mode === 'user' ? !x.off && !own.off : !(own.off ?? x.off);
                const value = mode === 'user' ? (own.approval ?? '') : (own.approval ?? x.approval);
                return (
                  <li key={x.name} className={`ai-mcp-tool ${on ? '' : 'is-off'}`} data-tool={x.name}>
                    <Toggle label={t('{tool} verwenden', { tool: x.name })} checked={on} disabled={adminOff} onChange={(v) => void save(x.name, { off: !v })} />
                    <span className="mono ai-mcp-tool-name">{x.name}</span>
                    <span className="ai-mcp-tool-badges">
                      {x.readOnly && <span className="badge">{t('nur lesend')}</span>}
                      {x.destructive && <span className="badge badge-warn">{t('verändert Daten')}</span>}
                      {adminOff && <span className="badge">{t('vom Admin aus')}</span>}
                    </span>
                    <Segmented<AiMcpApproval | ''>
                      className="ai-mcp-tool-rule"
                      label={t('Freigabe für {tool}', { tool: x.name })}
                      value={value}
                      disabled={!on || adminNever}
                      // The inherited admin rule stays visible (touch screens have no tooltips).
                      options={[
                        ...(mode === 'user' ? [{ value: '' as const, label: t('Standard ({rule})', { rule: t(NAMES[x.approval]) }) }] : []),
                        ...(['auto', 'ask', 'never'] as const).map((a) => ({ value: a, label: t(NAMES[a]) })),
                      ]}
                      onChange={(v) => void save(x.name, { approval: (v || undefined) as AiMcpApproval | undefined })}
                    />
                    {x.description && <div className="faint ai-mcp-tool-desc">{x.description}</div>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
