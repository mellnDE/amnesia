import { Fragment, useEffect, useState } from 'react';
import { isPlanConnection, locale, speaksWithStyle, t, type AiConnectionDTO, type AiModelDTO, type AiServerSettings, type AiServerSettingsPatch } from '@vault/shared';
import type { AiLiveAdminStatus, AiLiveModelStatus, AiLiveSpeechOffer, AiLiveTestResult } from '@vault/api-client';
import { ChevronDown } from 'lucide-react';
import { api } from '../../../lib/connection';
import { Reveal } from '../Reveal';
import { toastError } from '../../../lib/store';
import { NumberSetting, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, TextSetting, ToggleSetting } from '../../../components/settings-ui';
import { voiceLabel } from '../AiSettings';

const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/**
 * Administration → KI → Live-Modus: speech recognition and output (built in or a speech server), voices, the models
 * of the answer and the conversation; what is rarely changed sits under "Weitere Einstellungen" (2.18.1, R-10).
 */
export function AdminLiveSection({
  settings,
  connections,
  models,
  setSettings,
}: {
  settings: AiServerSettings;
  connections: AiConnectionDTO[];
  models: AiModelDTO[];
  /** Resolves true only when the change was saved (W-4). */
  setSettings: (patch: AiServerSettingsPatch) => Promise<boolean>;
}) {
  const v = settings.voice;
  const set = (voice: Partial<AiServerSettings['voice']>): Promise<boolean> => setSettings({ voice });
  const [status, setStatus] = useState<AiLiveAdminStatus | null>(null);
  const [busy, setBusy] = useState<'turn' | null>(null);
  const [ttsOwnUrl, setTtsOwnUrl] = useState(!!v.ttsUrl);
  const [more, setMore] = useState(false);
  // What the speech servers offer (beta.3): asked when the server changes, again on request.
  const [offer, setOffer] = useState<{ stt?: AiLiveSpeechOffer | null; tts?: AiLiveSpeechOffer | null }>({});
  const [asking, setAsking] = useState<'stt' | 'tts' | null>(null);
  const ask = async (part: 'stt' | 'tts', loud = false) => {
    setAsking(part);
    try {
      const o = await api.adminAiLiveDiscover(part);
      setOffer((cur) => ({ ...cur, [part]: o }));
    } catch (e) {
      setOffer((cur) => ({ ...cur, [part]: null }));
      if (loud) toastError(e);
    } finally {
      setAsking(null);
    }
  };
  const sttServer = v.enabled && v.sttEngine === 'server' && !!(v.connectionId || v.url);
  const ttsServer = v.enabled && v.ttsEngine === 'server' && !!(v.ttsConnectionId || v.ttsUrl || v.connectionId || v.url);
  useEffect(() => {
    if (sttServer) void ask('stt');
  }, [sttServer, v.connectionId, v.url]);
  useEffect(() => {
    if (ttsServer) void ask('tts');
  }, [ttsServer, v.ttsConnectionId, v.ttsUrl, v.connectionId, v.url, v.ttsModel]);
  const downloading = !!status?.models.some((m) => m.downloading);
  useEffect(() => {
    api.adminAiLive().then(setStatus, () => setStatus(null));
  }, []);
  // A model is loading: show the progress.
  useEffect(() => {
    if (!downloading) return;
    const timer = window.setInterval(() => api.adminAiLive().then(setStatus, () => {}), 1000);
    return () => window.clearInterval(timer);
  }, [downloading]);
  const off = !v.enabled;
  const speechConnections = connections.filter((c) => c.type === 'openai' || c.type === 'google');
  const model = async (m: AiLiveModelStatus, load: boolean) => {
    try {
      setStatus(await api.adminAiLiveModel(m.id, load));
    } catch (e) {
      toastError(e);
    }
  };
  const modelRow = (m: AiLiveModelStatus) => (
    <Fragment key={m.id}>
      <SettingItem
        name={m.name}
        desc={
          m.downloading
            ? t('Lädt … {done} von {total}', {
                done: mb(m.received),
                total: mb(m.size),
              })
            : m.ready
              ? t('Geladen, läuft auf diesem Server.')
              : t('Nicht geladen ({size}, von GitHub, per Prüfsumme kontrolliert).', { size: mb(m.size) })
        }
      >
        <button type="button" className="btn" disabled={off || m.downloading} onClick={() => void model(m, !m.ready)}>
          {m.downloading ? t('Lädt …') : m.ready ? t('Entfernen') : t('Modell laden')}
        </button>
      </SettingItem>
      {m.error && !m.downloading && <p className="setting-desc error-text">{m.error}</p>}
    </Fragment>
  );
  const voiceModels = (kind: 'stt' | 'tts') => status?.models.filter((m) => m.kind === kind) ?? [];
  const seeing = models.filter((m) => m.enabled && m.kind !== 'image' && m.vision);

  const turnModel = async (load: boolean) => {
    setBusy('turn');
    try {
      setStatus(await api.adminAiLiveTurnModel(load));
    } catch (e) {
      toastError(e);
      api.adminAiLive().then(setStatus, () => {});
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <SettingsHeading>{t('Live-Modus')}</SettingsHeading>
      <p className="setting-desc">
        {t(
          'Gespräche mit gesprochener Sprache wie im Sprachmodus von ChatGPT: jederzeit unterbrechen, Füllwörter, die Tonlage der Stimme, die Kamera, im Vault neben der Notiz. Auf Wunsch erledigt ein schnelles Modell das meiste sofort selbst, auch kurz nachschauen oder eine Notiz anlegen; Schweres und Aufträge mit mehreren Schritten übernimmt das ausführliche Modell mit Verlauf, Gedächtnis und Werkzeugen. Beide lassen sich unten festlegen, von jedem Benutzer ändern und im Gespräch umstellen. Spracherkennung und Sprachausgabe laufen eingebaut auf diesem Server oder auf einem OpenAI-kompatiblen Sprachdienst, etwa speaches und Qwen3-TTS auf einer GPU (Dienste „voice“ und „voice-tts“ der Compose-Datei).',
        )}
      </p>
      <ToggleSetting name={t('Live-Modus aktivieren')} checked={v.enabled} onChange={(enabled) => set({ enabled })} />
      <SettingsHeading>{t('Spracherkennung')}</SettingsHeading>
      <SegmentedSetting
        name={t('Spracherkennung läuft')}
        value={v.sttEngine}
        options={ENGINES()}
        disabled={off}
        onChange={(sttEngine) => set({ sttEngine })}
      />
      {v.sttEngine === 'builtin' ? (
        <>
          <p className="setting-desc">{t('Parakeet von NVIDIA erkennt 25 europäische Sprachen samt Satzzeichen und läuft auf dem Prozessor, ohne Zusatzdienst.')}</p>
          {voiceModels('stt').map(modelRow)}
        </>
      ) : (
        <>
          <SelectSetting
            name={t('Sprachdienst')}
            desc={t('Eine OpenAI-kompatible Verbindung (ihr Schlüssel wird verwendet) oder eine eigene Adresse ohne Schlüssel.')}
            value={v.connectionId}
            options={[['', t('Eigene Adresse')], ...speechConnections.map((c) => [c.id, c.name] as [string, string])]}
            disabled={off}
            onChange={(connectionId) => set({ connectionId })}
          />
          {!v.connectionId && (
            <TextSetting name={t('Adresse des Sprachdienstes')} desc={t('Mit /v1 am Ende, z. B. http://voice:8000/v1')} value={v.url} placeholder="http://voice:8000/v1" wide disabled={off} onChange={(url) => set({ url })} />
          )}
          <TextSetting
            name={t('Modell für Spracherkennung')}
            desc={t('speaches: z. B. deepdml/faster-whisper-large-v3-turbo-ct2; OpenAI: whisper-1 oder gpt-4o-transcribe; OpenRouter: openai/whisper-large-v3')}
            value={v.sttModel}
            list="live-stt-models"
            wide
            disabled={off}
            onChange={(sttModel) => set({ sttModel })}
          />
          <Suggestions id="live-stt-models" items={offer.stt?.models} />
          <OfferRow part="stt" offer={offer.stt} asking={asking === 'stt'} off={off} onAsk={() => void ask('stt', true)} />
        </>
      )}
      <TextSetting name={t('Sprache')} desc={t('Kürzel wie „de“; leer = automatisch erkennen')} value={v.language} placeholder="de" list="live-languages" disabled={off} onChange={(language) => set({ language })} />
      <Suggestions id="live-languages" items={offer.tts?.languages} />
      <SpeechTest part="stt" off={off} />

      <SettingsHeading>{t('Sprachausgabe')}</SettingsHeading>
      <SegmentedSetting
        name={t('Sprachausgabe läuft')}
        value={v.ttsEngine}
        options={ENGINES()}
        disabled={off}
        onChange={(ttsEngine) => set({ ttsEngine })}
      />
      {v.ttsEngine === 'builtin' ? (
        <p className="setting-desc">
          {t(
            'Piper-Stimmen auf dem Prozessor: schnell, aber hörbar künstlich. Natürlicher klingt Qwen3-TTS als Sprachdienst auf einer GPU (Dienst „voice-tts“ der Compose-Datei). Geladene Stimmen springen auch ein, wenn der Sprachdienst ausfällt.',
          )}
        </p>
      ) : (
        <>
          <SelectSetting
            name={t('Sprachdienst für die Ausgabe')}
            desc={t('Etwa Qwen3-TTS auf vLLM-Omni neben speaches für die Erkennung.')}
            value={v.ttsConnectionId || (ttsOwnUrl ? '__url' : '')}
            options={[['', t('Wie bei der Spracherkennung')], ['__url', t('Eigene Adresse')], ...speechConnections.map((c) => [c.id, c.name] as [string, string])]}
            disabled={off}
            onChange={(value) => {
              setTtsOwnUrl(value === '__url');
              set(value === '__url' ? { ttsConnectionId: '' } : value ? { ttsConnectionId: value, ttsUrl: '' } : { ttsConnectionId: '', ttsUrl: '' });
            }}
          />
          {!v.ttsConnectionId && ttsOwnUrl && (
            <TextSetting
              name={t('Adresse für die Sprachausgabe')}
              desc={t('Mit /v1 am Ende, z. B. http://voice-tts:8091/v1')}
              value={v.ttsUrl}
              placeholder="http://voice-tts:8091/v1"
              wide
              disabled={off}
              onChange={(ttsUrl) => set({ ttsUrl })}
            />
          )}
          <TextSetting
            list="live-tts-models"
            name={t('Modell für Sprachausgabe')}
            desc={t('Qwen3-TTS: Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice; speaches: z. B. speaches-ai/piper-de_DE-thorsten-high; OpenAI: gpt-4o-mini-tts; OpenRouter: openai/gpt-4o-mini-tts, google/gemini-2.5-flash-preview-tts')}
            value={v.ttsModel}
            wide
            disabled={off}
            onChange={(ttsModel) => set({ ttsModel })}
          />
          <Suggestions id="live-tts-models" items={offer.tts?.models} />
          <OfferRow part="tts" offer={offer.tts} asking={asking === 'tts'} off={off} onAsk={() => void ask('tts', true)} />
          {offer.tts?.voices.length ? (
            <VoicePicker offered={offer.tts.voices} value={v.voices} disabled={off} onChange={(voices) => set({ voices })} />
          ) : (
            <TextSetting
              name={t('Stimmen')}
              desc={t('Kommagetrennt, die erste ist der Standard (Qwen3-TTS: vivian, ryan, serena, aiden …; OpenAI: z. B. marin, cedar; Piper: leer lassen)')}
              value={v.voices}
              wide
              disabled={off}
              onChange={(voices) => set({ voices })}
            />
          )}
        </>
      )}
      {voiceModels('tts').map(modelRow)}
      {/* Only a speech server model that follows instructions speaks with a tone (R-8); the others always speak alike. */}
      {v.ttsEngine === 'server' && speaksWithStyle(v.ttsModel) ? (
        <SegmentedSetting
          name={t('Ton der Stimme')}
          desc={t('„Leicht gefärbt“: Das Modell gibt jeder Antwort eine leichte Färbung aus einer ruhigen Auswahl (warm, sachlich, freundlich …), die im Gespräch bleibt. „Neutral“: Die Stimme spricht stets gleich ruhig.')}
          value={v.tone}
          options={[
            { value: 'calm', label: t('Leicht gefärbt') },
            { value: 'neutral', label: t('Neutral') },
          ]}
          disabled={off}
          onChange={(tone) => set({ tone })}
        />
      ) : (
        <p className="setting-desc live-tone-fixed">{t('Diese Stimme spricht immer gleich ruhig.')}</p>
      )}
      <SegmentedSetting
        name={t('Sprechtempo')}
        desc={v.ttsEngine === 'server' ? t('Bei Qwen3-TTS kommt der erste Ton bei jedem Tempo außer 1,0 später, weil die Antwort dann nicht gestreamt wird.') : undefined}
        value={v.speed}
        options={[...new Set([0.9, 1, 1.1, v.speed])].sort((a, b) => a - b).map((n) => ({ value: n, label: n.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 2 }) }))}
        disabled={off}
        onChange={(speed) => set({ speed })}
      />
      <SpeechTest part="tts" off={off} />
      <SettingsHeading>{t('Antwort')}</SettingsHeading>
      <SelectSetting
        name={t('Ausführliches Modell')}
        desc={t('Standard für schwere Fragen und Aufträge mit mehreren Schritten im Gespräch; springt ein, wenn das schnelle Modell eine Aktion nur ankündigt. Jeder Benutzer kann ein eigenes wählen und es im Gespräch umstellen.')}
        value={v.mainModel}
        options={[['', t('Wie im Chat')], ...models.filter((m) => m.enabled && m.kind !== 'image').map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
        disabled={off}
        onChange={(mainModel) => set({ mainModel })}
      />
      <SelectSetting
        name={t('Schnelles Modell')}
        desc={t('Ein kleines, schnelles Modell entscheidet bei jeder Frage in etwa einer Zehntelsekunde: Einfaches erledigt es selbst, nur Schweres (Nachdenken, lange Erklärungen, Aufträge mit mehreren Schritten) geht an das ausführliche Modell. Gut geeignet: kleine Modelle ohne Denken, z. B. gemma oder ministral in Ollama, Claude Haiku, gpt-4o-mini, Gemini Flash.')}
        value={v.routerModel}
        options={[['', t('Aus')], ...models.filter((m) => m.enabled && m.kind !== 'image').map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
        disabled={off}
        onChange={(routerModel) => set({ routerModel })}
      />
      <ToggleSetting
        name={t('Schnelles Modell nutzt Werkzeuge')}
        desc={t('Das schnelle Modell schaut selbst kurz im Netz nach (Wetter, Nachrichten) und liest oder legt einzelne Notizen an. Aufträge mit mehreren Schritten übernimmt immer das ausführliche Modell. Aus: Jeder Auftrag geht an das ausführliche Modell (langsamer, aber bei sehr kleinen Modellen zuverlässiger).')}
        checked={v.fastTools}
        disabled={off || !v.routerModel}
        onChange={(fastTools) => set({ fastTools })}
      />
      {v.routerModel !== v.mainModel && isPlanConnection(models.find((m) => m.id === v.routerModel)?.connectionType) && <p className="setting-desc live-router-same">{t('Läuft über ein Abo und startet bei jeder Frage neu – zu langsam für das schnelle Modell, im Gespräch bleibt es aus. Empfohlen: ein kleines lokales Modell (Ollama), z. B. gemma4:e2b oder ministral-3:3b.')}</p>}
      {v.routerModel && models.find((m) => m.id === v.routerModel)?.isDefault && (
        <p className="setting-desc live-router-same">{t('Das schnelle Modell ist das Standardmodell: Wer mit ihm spricht, hat kein schnelles Modell. Es wirkt nur, wenn das ausführliche Modell ein anderes ist.')}</p>
      )}
      <SettingsHeading>{t('Gespräch')}</SettingsHeading>
      <SegmentedSetting
        name={t('Wartezeit nach dem Sprechen')}
        desc={t('Wie lange eine Pause sein muss, bis die KI antwortet. Kurz antwortet schneller, schneidet aber Sätze nach einer Atempause eher ab. Jeder Benutzer kann es für sich ändern.')}
        value={v.endPause}
        options={[
          { value: 'short', label: t('Kurz') },
          { value: 'normal', label: t('Normal') },
          { value: 'long', label: t('Lang') },
        ]}
        disabled={off}
        onChange={(endPause) => set({ endPause })}
      />
      <ToggleSetting name={t('Füllwörter')} desc={t('„Hm …“, während das Modell nachdenkt, und „Moment, ich schau kurz nach“ bei Werkzeugen.')} checked={v.fillers} disabled={off} onChange={(fillers) => set({ fillers })} />
      {/* Rarely changed: folded away so the page stays short (beta.3). */}
      <button type="button" className="settings-heading live-more" aria-expanded={more} onClick={() => setMore(!more)}>
        {t('Weitere Einstellungen')}
        <ChevronDown size={14} className="live-more-chevron" />
      </button>
      <Reveal show={more}>
        <SelectSetting
          name={t('Nachdenken im Live-Modus')}
          desc={t('Nachdenken kostet Sekunden bis Minuten vor dem ersten Wort. Manche Modelle denken trotzdem (z. B. qwen3-vl in Ollama); für Gespräche eignen sich Modelle ohne Denken.')}
          value={v.thinking}
          options={[
            ['off', t('Aus (schnellste Antwort)')],
            ['auto', t('Nur bei schweren Fragen (mit schnellem Modell)')],
            ['chat', t('Wie in der Eingabe eingestellt')],
          ]}
          disabled={off}
          onChange={(thinking) => set({ thinking })}
        />
        <NumberSetting name={t('Längste Antwort')} desc={t('Grenze für eine gesprochene Antwort ohne Nachdenken.')} value={v.maxAnswerTokens} min={100} max={8000} step={50} unit={t('Tokens')} disabled={off} onChange={(maxAnswerTokens) => set({ maxAnswerTokens })} />
        <ToggleSetting name={t('Zuhör-Signale')} desc={t('Ein leises „Mhm“ in Pausen, wenn jemand länger spricht.')} checked={v.backchannels} disabled={off} onChange={(backchannels) => set({ backchannels })} />
        <ToggleSetting name={t('Tonlage auswerten')} desc={t('Fällt die Stimme gegenüber ihrem gewohnten Klang auf (Tonhöhe, Tempo, Lautstärke, gemessen im Browser), geht ein kurzer, neutraler Hinweis an das Modell. Die Aufnahme selbst wird nicht gespeichert.')} checked={v.prosody} disabled={off} onChange={(prosody) => set({ prosody })} />
        <SelectSetting
          name={t('Bild-Helfer')}
          desc={t('Beschreibt Kamerabilder für Chat-Modelle, die selbst keine Bilder sehen.')}
          value={v.visionModel}
          options={[['', t('Keiner')], ...seeing.map((m) => [m.id, m.displayName || m.modelId] as [string, string])]}
          disabled={off}
          onChange={(visionModel) => set({ visionModel })}
        />
        <NumberSetting
          name={t('Kontextlänge im Gespräch')}
          desc={t('Für Modelle ohne eigene Kontextlänge, solange ein Gespräch sie nutzt. Ollama reserviert dafür Speicher auf der GPU: Kleiner lässt mehr Platz für die Sprachausgabe, die sonst stockt. 0 = Standard des Ollama-Servers.')}
          value={v.contextLength}
          min={0}
          max={262144}
          step={1024}
          unit={t('Tokens')}
          disabled={off}
          onChange={(contextLength) => set({ contextLength })}
        />
        <NumberSetting name={t('Höchstdauer eines Gesprächs')} value={v.maxMinutes} min={1} max={240} unit={t('Minuten')} disabled={off} onChange={(maxMinutes) => set({ maxMinutes })} />
        <SettingItem
          name={t('Erkennung des Gesprächsendes')}
          desc={
            status?.turnModel
              ? t('Smart Turn v3.2 ist geladen (8,7 MB, läuft im Browser). Es erkennt auch an der Satzmelodie, ob jemand fertig ist.')
              : t('Ohne Modell entscheidet die Länge der Pause. Smart Turn v3.2 (Pipecat, BSD-Lizenz, 8,7 MB) erkennt an der Satzmelodie, ob jemand fertig ist, auch auf Deutsch. Es wird von Hugging Face geladen und per Prüfsumme kontrolliert.')
          }
        >
          <button type="button" className="btn" disabled={busy === 'turn'} onClick={() => void turnModel(!status?.turnModel)}>
            {busy === 'turn' ? t('Lädt …') : status?.turnModel ? t('Entfernen') : t('Modell laden')}
          </button>
        </SettingItem>
        {status?.turnError && <p className="setting-desc error-text">{status.turnError}</p>}
      </Reveal>
    </>
  );
}

/** Where speech recognition or output runs (W-8: a segmented control, the description says where). */
const ENGINES = (): { value: 'builtin' | 'server'; label: string }[] => [
  { value: 'builtin', label: t('Eingebaut') },
  { value: 'server', label: t('Sprachdienst') },
];

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`);

/**
 * Test of the speech output (spoken and played here) or of the recognition (a spoken sentence recognized again),
 * with the saved settings above; says where it ran and how long it took (beta.3, L-1: one test at the bottom, silent).
 */
function SpeechTest({ part, off }: { part: 'tts' | 'stt'; off: boolean }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiLiveTestResult | null>(null);
  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.adminAiLiveTest(part);
      setResult(r);
      if (r.ok && r.audio) {
        const audio = new Audio(r.audio);
        audio.onended = audio.onerror = () => setBusy(false);
        await audio.play().catch(() => setBusy(false));
        return;
      }
    } catch (e) {
      toastError(e);
    }
    setBusy(false);
  };
  const name = part === 'tts' ? t('Sprachausgabe testen') : t('Spracherkennung testen');
  return (
    <>
      <SettingItem name={name} desc={part === 'tts' ? t('Spricht einen Satz mit den gespeicherten Einstellungen und spielt ihn hier ab.') : t('Spricht einen Satz und lässt ihn wieder erkennen.')}>
        <button type="button" className="btn" aria-label={name} disabled={off || busy} onClick={() => void run()}>
          {busy ? (part === 'tts' && result?.ok ? t('Spielt ab …') : t('Testet …')) : t('Testen')}
        </button>
      </SettingItem>
      {result && (
        <p className={`setting-desc ${result.ok ? 'live-test-ok' : 'error-text'}`} role="status">
          {!result.ok
            ? `${result.step === 'tts' ? t('Sprachausgabe') : t('Spracherkennung')}: ${result.error}${result.where ? ` (${result.where})` : ''}`
            : part === 'tts'
              ? t('Erster Ton nach {first}, fertig nach {total} für {audio} Sprache. Läuft auf: {where}{voice}.', {
                  first: result.ttsFirstAudioMs == null ? '–' : seconds(result.ttsFirstAudioMs),
                  total: seconds(result.ttsMs),
                  audio: seconds(result.seconds * 1000),
                  where: result.ttsEngine === 'builtin' ? `${t('eingebaut')} (${result.ttsWhere})` : result.ttsWhere,
                  voice: result.voice ? `, ${t('Stimme')} ${result.voice}` : '',
                })
              : t('Erkannt: „{text}“ in {stt}. Läuft auf: {where}.', {
                  text: result.heard ?? '',
                  stt: seconds(result.sttMs ?? 0),
                  where: result.sttEngine === 'builtin' ? `${t('eingebaut')} (${result.sttWhere})` : (result.sttWhere ?? ''),
                })}
        </p>
      )}
    </>
  );
}

function Suggestions({ id, items }: { id: string; items?: string[] }) {
  return (
    <datalist id={id}>
      {(items ?? []).map((m) => (
        <option key={m} value={m} />
      ))}
    </datalist>
  );
}

/** What the speech server offers, in one line, with a button to ask again. */
function OfferRow({ part, offer, asking, off, onAsk }: { part: 'stt' | 'tts'; offer: AiLiveSpeechOffer | null | undefined; asking: boolean; off: boolean; onAsk: () => void }) {
  const desc =
    offer === undefined
      ? t('Fragt den Dienst nach Modellen, Stimmen und Sprachen.')
      : offer === null
        ? t('Der Dienst war nicht zu erreichen.')
        : [
            offer.models.length === 1 ? t('1 Modell') : offer.models.length ? t('{n} Modelle', { n: offer.models.length }) : t('keine Modelle gemeldet'),
            part === 'tts' && (offer.voices.length === 1 ? t('1 Stimme') : offer.voices.length ? t('{n} Stimmen', { n: offer.voices.length }) : t('keine Stimmen gemeldet')),
            part === 'tts' && offer.languages.length > 0 && (offer.languages.length === 1 ? t('1 Sprache') : t('{n} Sprachen', { n: offer.languages.length })),
            offer.source === 'known' ? t('aus bekannten Listen') : offer.source === 'mixed' ? t('teils aus bekannten Listen') : t('vom Dienst'),
          ]
            .filter(Boolean)
            .join(' · ') + (offer.problems.length ? ` (${offer.problems.join('; ')})` : '');
  return (
    <SettingItem name={t('Angebot des Dienstes')} desc={desc}>
      <button type="button" className="btn" disabled={off || asking} onClick={onAsk}>
        {asking ? t('Fragt …') : t('Vom Dienst abrufen')}
      </button>
    </SettingItem>
  );
}

/** The speakers of Qwen3-TTS CustomVoice (none of them a native German speaker). */
const QWEN_VOICES = ['vivian', 'serena', 'ryan', 'aiden', 'ono_anna', 'sohee', 'dylan', 'eric', 'uncle_fu'];

/** The voices offered to users, ticked from what the server has; the default one speaks when nobody chooses. */
function VoicePicker({ offered, value, disabled, onChange }: { offered: string[]; value: string; disabled: boolean; onChange: (voices: string) => void }) {
  const parse = (text: string) =>
    text
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  // Shown at once; saved in the background (the settings come back a moment later).
  const [chosen, setChosen] = useState(() => parse(value));
  useEffect(() => setChosen(parse(value)), [value]);
  const all = [...offered, ...chosen.filter((c) => !offered.includes(c))];
  const save = (list: string[]) => {
    setChosen(list);
    onChange(list.join(', '));
  };
  const toggle = (voice: string) => save(chosen.includes(voice) ? chosen.filter((c) => c !== voice) : [...chosen, voice]);
  return (
    <SettingItem name={t('Stimmen')} desc={t('Angehakte Stimmen stehen zur Wahl; die Standardstimme spricht, wenn niemand eine wählt.')} wide>
      <div className="live-voices">
        {all.map((voice) => (
          <label key={voice} className="live-voice">
            <input type="checkbox" checked={chosen.includes(voice)} disabled={disabled} onChange={() => toggle(voice)} />
            {voiceLabel(voice)}
          </label>
        ))}
      </div>
      {all.some((v) => QWEN_VOICES.includes(v)) && (
        <p className="setting-desc">{t('Keine der Qwen-Stimmen spricht Deutsch als Muttersprache. Gemessen (20 deutsche Sätze): am verständlichsten vivian, dylan und uncle_fu, am gleichmäßigsten ono_anna und sohee; serena, ryan und aiden rutschen öfter ab.')}</p>
      )}
      {chosen.length > 1 && (
        <label className="live-voice-default">
          {t('Standardstimme')}{' '}
          <select className="input small" value={chosen[0]} disabled={disabled} aria-label={t('Standardstimme')} onChange={(e) => save([e.target.value, ...chosen.filter((c) => c !== e.target.value)])}>
            {chosen.map((c) => (
              <option key={c} value={c}>
                {voiceLabel(c)}
              </option>
            ))}
          </select>
        </label>
      )}
    </SettingItem>
  );
}
