import { useEffect, useMemo, useState } from 'react';
import { FileText, SearchX } from 'lucide-react';
import { t, type AiAttachment, type AiMcpPromptEntry, type AiMcpResourceInfo } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { EmptyState, Modal } from '../../components/ui';

/** The arguments of an MCP prompt picked in the /-menu; its text then goes into the input. */
export function McpPromptDialog({ entry, onDone, onClose }: { entry: AiMcpPromptEntry; onDone: (text: string) => void; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const missing = entry.arguments.some((a) => a.required && !values[a.name]?.trim());
  const run = async () => {
    setBusy(true);
    try {
      onDone(await api.aiMcpPrompt(entry.serverId, entry.name, Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()))));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={entry.title ?? entry.name}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || missing} onClick={() => void run()}>
            {t('Übernehmen')}
          </button>
        </>
      }
    >
      <form
        className="modal-body"
        onSubmit={(e) => {
          e.preventDefault();
          if (!missing) void run();
        }}
      >
        <p className="setting-desc ai-dialog-intro">
          {entry.description ?? ''} {t('Prompt von „{server}“. Der Text kommt ins Eingabefeld.', { server: entry.serverName })}
        </p>
        {entry.arguments.map((a, i) => (
          <div key={a.name} className="field">
            <label htmlFor={`mcp-arg-${a.name}`}>
              {a.name}
              {a.required ? ' *' : ''}
            </label>
            <input id={`mcp-arg-${a.name}`} className="input" autoFocus={i === 0} value={values[a.name] ?? ''} placeholder={a.description ?? ''} onChange={(e) => setValues((v) => ({ ...v, [a.name]: e.target.value }))} />
          </div>
        ))}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Resources of the MCP servers, searchable; a click attaches one to the question (as a text file). */
export function McpResourceDialog({ onPick, onClose }: { onPick: (file: AiAttachment) => void; onClose: () => void }) {
  const [list, setList] = useState<(AiMcpResourceInfo & { serverId: string; serverName: string })[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // A failed load is shown as such, not as "no resources" (W-23).
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .aiMcpResources()
      .then(setList)
      .catch((e: Error) => setError(e.message));
  }, []);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list ?? []).filter((r) => !needle || `${r.title ?? ''} ${r.name} ${r.uri} ${r.description ?? ''}`.toLowerCase().includes(needle));
  }, [list, q]);
  const pick = async (r: AiMcpResourceInfo & { serverId: string }) => {
    setBusy(r.uri);
    try {
      onPick(await api.attachAiMcpResource(r.serverId, r.uri));
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      title={t('Aus MCP anhängen')}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <input className="input" autoFocus value={q} placeholder={t('Ressourcen durchsuchen …')} aria-label={t('Ressourcen durchsuchen')} onChange={(e) => setQ(e.target.value)} />
        {error ? (
          <p className="ai-error">{t('Fehler: {message}', { message: error })}</p>
        ) : list === null ? (
          <EmptyState compact title={t('Lädt …')} />
        ) : shown.length === 0 ? (
          list.length ? <EmptyState compact icon={<SearchX size={20} />} title={t('Keine Ressource passt.')} /> : <EmptyState compact icon={<FileText size={20} />} title={t('Die MCP-Server bieten keine Ressourcen an.')} />
        ) : (
          <ul className="ai-mcp-resources">
            {shown.map((r) => (
              <li key={`${r.serverId} ${r.uri}`}>
                <button type="button" disabled={busy !== null} onClick={() => void pick(r)}>
                  <FileText size={15} />
                  <span className="ai-mcp-res-text">
                    <span className="ai-mcp-res-name">{r.title ?? r.name}</span>
                    <span className="faint">
                      {r.serverName} · {r.uri}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
