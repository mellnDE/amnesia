import { useEffect, useId, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { GHOST_CLOUD_RATE, t, tn, type AiConnectionDTO, type AiModelDTO, type AiServerSettings, type EmbeddingModelOption, type EmbeddingStatusDTO, type GhostModelChoice } from '@vault/shared';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { confirm } from '../components/ui';
import { NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, TextSetting, Toggle, ToggleSetting } from '../components/settings-ui';
import { formatBytes, relativeTime } from '../lib/util';

type SetSettings = (patch: { embeddings?: Partial<AiServerSettings['embeddings']>; ghostText?: Partial<AiServerSettings['ghostText']> }) => Promise<boolean>;

/** Connection types with an embedding endpoint (Ollama, OpenAI-compatible, Gemini's OpenAI endpoint). */
const EMBED_TYPES = new Set(['ollama', 'openai', 'google']);

/**
 * Administration → KI → Ähnliche Notizen (2.19, look of the preview K4): the embedding index (switch, connection and
 * model, vaults, progress with "Neu aufbauen" and pause). The writing suggestions have their own page below.
 */
/** A model in the picker: says when the text leaves the server and when only some can use it (B-19). */
export function ghostOption(name: string, c: GhostModelChoice | undefined): string {
  if (!c) return name;
  const marks = [c.plan ? t('Abo') : '', c.local ? '' : t('nicht lokal'), c.reach === 'nobody' ? t('für niemanden nutzbar') : c.reach === 'owner' ? t('nur für den Besitzer des Abos') : c.reach === 'some' ? t('nur für freigegebene Benutzer') : ''].filter(Boolean);
  return marks.length ? `${name} – ${marks.join(', ')}` : name;
}

/** What the chosen model means: where the text goes, and that other users get nothing from someone else's plan. */
export function ghostModelHint(c: GhostModelChoice | undefined): string {
  const parts = [t('Jedes aktivierte Chat-Modell; klein und schnell ist besser. Vorschläge gibt es nur für Benutzer, die das Modell auch im Chat verwenden dürfen.')];
  if (c && !c.local) parts.push(t('Achtung: Der Text vor dem Cursor und der Notiztitel gehen bei jeder Tipp-Pause an diesen Dienst. Das verbraucht Kosten oder Abo-Kontingent; höchstens {n} Vorschläge pro Minute und Benutzer.', { n: GHOST_CLOUD_RATE }));
  if (c?.plan) parts.push(t('Abo-Modell: Jede Tipp-Pause löst automatisch einen Aufruf aus und verbraucht das 5-Stunden-Kontingent. Ob das mit den Nutzungsbedingungen des Anbieters vereinbar ist, prüfst du als Betreiber selbst.'));
  if (c && !c.local) parts.push(t('Jeder Benutzer muss diesem Empfänger selbst zustimmen; wechselst du Modell oder Verbindung, fragt es erneut.'));
  if (c?.reach === 'owner') parts.push(t('Ein Claude-Abo gehört einem Benutzer: Nur er bekommt damit Vorschläge, alle anderen keine.'));
  if (c?.reach === 'nobody') parts.push(t('Die Zugriffsliste des Modells schließt den Besitzer des Abos aus: So bekommt niemand Vorschläge.'));
  return parts.join(' ');
}

export function AdminAiEmbeddings({ settings, connections, setSettings }: { settings: AiServerSettings; connections: AiConnectionDTO[]; setSettings: SetSettings }) {
  const e = settings.embeddings;
  const [status, setStatus] = useState<EmbeddingStatusDTO | null>(null);
  const [options, setOptions] = useState<EmbeddingModelOption[]>([]);
  const listId = useId();
  const embedConns = connections.filter((c) => EMBED_TYPES.has(c.type));

  // Progress while the page is open (every 2 s while a run goes on, else every 10 s).
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () =>
      api
        .embeddingStatus()
        .then((s) => {
          if (!alive) return;
          setStatus(s);
          timer = setTimeout(poll, s.running ? 2000 : 10_000);
        })
        .catch(() => alive && (timer = setTimeout(poll, 10_000)));
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [e.enabled, e.model, e.connectionId]);

  useEffect(() => {
    if (!e.connectionId) return setOptions([]);
    let alive = true;
    api
      .embeddingModels(e.connectionId)
      .then((m) => alive && setOptions(m))
      .catch(() => alive && setOptions([]));
    return () => {
      alive = false;
    };
  }, [e.connectionId]);

  const rebuild = async () => {
    const ok = await confirm({ title: t('Index neu aufbauen?'), message: t('Alle Vektoren werden gelöscht und im Hintergrund neu berechnet.'), okLabel: t('Neu aufbauen') });
    if (ok) setStatus(await api.rebuildEmbeddings().catch((err) => (toastError(err), status)));
  };
  const togglePause = async () => setStatus(await api.pauseEmbeddings(!status?.paused).catch((err) => (toastError(err), status)));

  const shown = status?.vaults.filter((v) => v.on) ?? [];
  const sum = (k: 'notes' | 'embedded' | 'protectedNotes' | 'bytes') => shown.reduce((n, v) => n + v[k], 0);
  const indexDesc = !status
    ? t('Lädt …')
    : [
        t('{done} von {notes} Notizen', { done: sum('embedded'), notes: sum('notes') - sum('protectedNotes') }),
        formatBytes(sum('bytes')),
        status.lastRunAt ? t('zuletzt {when}', { when: relativeTime(status.lastRunAt) }) : null,
        sum('protectedNotes') ? tn(sum('protectedNotes'), '{n} geschützte ausgelassen', '{n} geschützte ausgelassen', { n: sum('protectedNotes') }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
  const embedConn = connections.find((c) => c.id === e.connectionId);

  return (
    <>
      <SettingsHeading>{t('Ähnliche Notizen')}</SettingsHeading>
      <ToggleSetting
        name={t('Ähnliche Notizen anbieten')}
        desc={t('Rechnet für jede Notiz Vektoren mit einem Embedding-Modell; im rechten Panel stehen dann inhaltlich ähnliche Notizen. Geschützte Notizen werden nie indexiert.')}
        checked={e.enabled}
        onChange={(enabled) => void setSettings({ embeddings: { enabled } })}
      />
      <SelectSetting
        name={t('Verbindung')}
        desc={t('Ollama (/api/embed) oder ein OpenAI-kompatibler Dienst (/v1/embeddings).')}
        value={e.connectionId}
        options={[['', t('Keine')], ...embedConns.map((c): [string, string] => [c.id, c.name])]}
        onChange={(connectionId) => void setSettings({ embeddings: { connectionId } })}
      />
      <TextSetting
        name={t('Embedding-Modell')}
        desc={t('Zum Beispiel nomic-embed-text oder bge-m3 (bei Ollama vorher mit „ollama pull“ laden). Ein anderes Modell baut den Index neu auf.')}
        value={e.model}
        list={listId}
        placeholder="nomic-embed-text"
        onChange={(model) => setSettings({ embeddings: { model } })}
      />
      {status?.embeddingLocal === false && embedConn && (
        <p className="setting-desc embed-warning" role="note">
          {t('Diese Verbindung ist nicht lokal: Alle Notizen der gewählten Vaults gehen an {name} ({url}).', { name: embedConn.name, url: embedConn.baseUrl })}
        </p>
      )}
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o.id} value={o.id} />
        ))}
      </datalist>
      <SegmentedSetting
        name={t('Vaults')}
        desc={t('Ein Vault, der herausgenommen wird, verliert seine Vektoren.')}
        value={e.allVaults ? 'all' : 'some'}
        options={[
          { value: 'all', label: t('Alle Vaults') },
          { value: 'some', label: t('Ausgewählte') },
        ]}
        onChange={(v) => void setSettings({ embeddings: { allVaults: v === 'all' } })}
      />
      {!e.allVaults &&
        status?.vaults.map((v) => (
          <SettingItem key={v.vaultId} name={v.name}>
            <Toggle
              label={v.name}
              checked={e.vaultIds.includes(v.vaultId)}
              onChange={(on) => void setSettings({ embeddings: { vaultIds: on ? [...e.vaultIds, v.vaultId] : e.vaultIds.filter((x) => x !== v.vaultId) } })}
            />
          </SettingItem>
        ))}
      <SettingItem
        name={t('Index')}
        desc={
          <>
            {indexDesc}
            {status?.running && <div className="embed-progress">{t('Läuft: {done} von {total} Notizen', { done: status.done, total: status.total })}</div>}
            {status?.paused && <div className="embed-progress">{t('Angehalten')}</div>}
            {status?.error && <div className="error-text embed-error">{status.error}</div>}
          </>
        }
      >
        <div className="row embed-actions">
          <button type="button" className="btn small" disabled={!status?.enabled} onClick={() => void togglePause()}>
            {status?.paused ? <Play size={13} /> : <Pause size={13} />} {status?.paused ? t('Fortsetzen') : t('Anhalten')}
          </button>
          <button type="button" className="btn small" disabled={!status?.enabled} onClick={() => void rebuild()}>
            <RefreshCw size={13} /> {t('Neu aufbauen')}
          </button>
        </div>
      </SettingItem>
    </>
  );
}

/** Administration → KI → Schreibvorschläge: the switch, the model and the limit (a page of its own since 2.19.1). */
export function AdminAiGhostText({ settings, models, setSettings }: { settings: AiServerSettings; models: AiModelDTO[]; setSettings: SetSettings }) {
  const g = settings.ghostText;
  const [ghostModels, setGhostModels] = useState<GhostModelChoice[]>([]);
  useEffect(() => {
    let alive = true;
    api
      .embeddingStatus()
      .then((s) => alive && setGhostModels(s.ghostModels ?? []))
      .catch(() => alive && setGhostModels([]));
    return () => {
      alive = false;
    };
  }, []);
  // Every enabled chat model (the server says which, B-19); the chosen one stays listed so the field is honest.
  const choices = new Map(ghostModels.map((c) => [c.id, c]));
  const chatModels = models.filter((m) => choices.has(m.id) || m.id === g.modelId);
  const chosen = choices.get(g.modelId);

  return (
    <>
      <SettingsHeading>{t('Schreibvorschläge')}</SettingsHeading>
      <ToggleSetting
        name={t('Schreibvorschläge erlauben')}
        desc={t('Grauer Vorschlag im Editor nach einer Tipp-Pause. Benutzer schalten ihn zusätzlich unter Einstellungen → Ask AI → Schreibvorschläge ein. Dabei gehen der Text vor dem Cursor und der Notiztitel an das Modell.')}
        checked={g.enabled}
        onChange={(enabled) => void setSettings({ ghostText: { enabled } })}
      />
      <SelectSetting
        name={t('Modell')}
        desc={ghostModelHint(chosen)}
        value={g.modelId}
        options={[['', t('Keins')], ...chatModels.map((m): [string, string] => [m.id, ghostOption(`${m.displayName || m.modelId} (${m.connectionName})`, choices.get(m.id))])]}
        onChange={(modelId) => void setSettings({ ghostText: { modelId } })}
      />
      <NumberSetting name={t('Vorschläge pro Minute und Benutzer')} value={g.ratePerMinute} min={1} max={240} onChange={(ratePerMinute) => void setSettings({ ghostText: { ratePerMinute } })} />
    </>
  );
}
