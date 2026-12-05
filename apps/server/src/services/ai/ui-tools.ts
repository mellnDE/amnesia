import { aiAskFieldSchema, type AiAskField, type AiPendingAsk, type AiToolSwitches, type UiValue, type UserDTO } from '@vault/shared';
import { newId } from '../users.js';
import { switchOn } from './code-tools.js';
import type { ToolEntry, ToolSource } from './tools.js';

/**
 * Interactive views in answers (2.20, "Intelligent UI"): the paragraph of the system prompt that teaches the model the
 * ```vault-ui and ```vault-app blocks (they are text of the answer, no tool – so they work with every model), and the
 * tool `ask_user`, which shows a form in the answer and waits for the user like the approval card.
 */

/** How long `ask_user` waits for an answer. */
export const ASK_WAIT_MS = 30 * 60_000;
const ASK_FIELDS_MAX = 8;

export interface UiSwitches {
  /** Admin switches. */
  settings: () => { uiEnabled: boolean; appsEnabled: boolean; appsAiEnabled?: boolean };
  /** The user's defaults of the switches in the input (`appsAi`: mini apps may ask the AI, a setting only). */
  userDefaults: (user: UserDTO) => { ui: boolean; apps: boolean; appsAi?: boolean };
}

/** Which of the two kinds are on for a question (admin, then the question's switch, then the user's default). */
export function uiKinds(deps: UiSwitches, user: UserDTO, tools: AiToolSwitches | undefined): { ui: boolean; apps: boolean; appsAi: boolean } {
  const s = deps.settings();
  const d = deps.userDefaults(user);
  const apps = s.appsEnabled && switchOn(tools, 'apps', d.apps);
  return { ui: s.uiEnabled && switchOn(tools, 'ui', d.ui), apps, appsAi: apps && s.appsAiEnabled !== false && d.appsAi !== false };
}

const UI_PROMPT = `## Interaktive Ansichten
Wenn ein Rechner, Vergleich, Diagramm, eine Checkliste, ein Formular, Plan, Quiz oder eine sortierbare Tabelle dem Nutzer mehr hilft als reiner Text, setze einen Codeblock \`\`\`vault-ui mit JSON in deine Antwort. Die App baut daraus eine Karte; Eingaben rechnen im Browser sofort neu, ohne dich. Nur wenn es wirklich hilft – nicht bei einfachen Fragen. Schreib davor einen kurzen Satz und wiederhole danach nicht alle Zahlen.
Aufbau: {"title":"…","state":{"name":Startwert},"computed":{"name":"=Formel"},"body":[Bausteine]}
Bausteine (Feld "type"): text{text: Markdown} · metric{label,value,format,unit} · callout{text,tone:info|success|warning|danger} · badge{text} · divider · slider{var,label,min,max,step,unit} · number{var,label,min,max,step} · input{var,label,placeholder} · select{var,label,options,style:"buttons"} · toggle{var,label} · date{var,label} · rating{var,label,max} · checklist{var,label,items} · chart{kind:line|bar|area|pie|scatter,x,series:[{label,values}],format} · table{columns,rows} · progress{label,value,max} · map{markers:[{lat,lng,label}],route:true nummeriert und verbindet sie (Straße, "line" = Luftlinie),profile:driving|cycling|foot} · mermaid{code} · button{label,action:send|set|reset|copy,message,set:{var:Wert}} · image{src,alt,caption}: src nur "vault:Vault/Pfad.png", Bildname aus diesem Chat oder data:image/…, nie http · quiz{var,mode:"step"|"all",questions:[…]} wertet selbst aus (var.score, var.total); Fragen je "type": choice{question,options,answer} · truefalse{answer:true|false} · input{question,answer,accept} zum Eintippen · cloze{text:"… {{Lösung|alt}} …"} · order{question,items} · match{question,pairs:[{left,right}]}, je explain; Arten mischen · flashcard{cards:[{front,back}]} · timer{mode:countdown|stopwatch|pomodoro,seconds} · list{var,columns:[{key,label,type:text|number|check|rating}],items}: editierbare Liste/Tabelle (Packliste, Plan, Entscheidungsmatrix) statt vieler Einzelfelder. Anordnen mit row, stack, grid{columns}, card{title}, tabs{tabs:[{label,children}]}, carousel (Seiten zum Blättern) und "children". Jeder Baustein kann "visible":"=Formel" haben.
Werte, die mit "=" beginnen, sind Formeln: + - * / % **, Vergleiche, && || !, a ? b : c, Listen [1,2], x => x*2. Nur diese Funktionen, keine JavaScript-Methoden, kein Math. oder state. (Variablen direkt beim Namen): round(x,stellen) fixed(x,stellen) floor ceil abs sqrt pow min max sum avg clamp len range(von,bis,schritt) map(liste,fn) filter find reduce sort slice concat join contains if format(x,"currency") pmt(zins,perioden,betrag) fv(zins,perioden,rate,start) today() days(a,b) adddays(datum,n).
Regeln: In Texten (label, title, text, unit) Formeln als {{Formel}} einsetzen: "Noch {{offen}} Tage". "computed" enthält nur Formel-Texte. table.rows ist eine Liste von Listen: [["A",1],["B","=x*2"]]. format: number|currency|integer|percent (Wert schon in %, 6.5 → 6,5 %)|ratio (Anteil 0–1, 0.25 → 25 %)|date|text. checklist speichert die Liste der angehakten Nummern: len(var) = erledigt. Liste wachsen lassen: button{action:"set",set:{"liste":"=concat(liste,[neu])"}}.
Ein button mit action "send" schickt dir die aktuellen Werte als neue Nachricht – nutze das, wenn du Eingaben auswerten sollst (Quiz, Bewertung, Plan anpassen). Bekommst du so eine Nachricht, beziehe dich auf die Werte.
Daten aus dem Vault (nur lesend, wenn der Nutzer danach fragt): "data":{"projekte":{"base":"Projekte.base","view":"Offen"}} oder {"query":"tag:#projekt","props":["status"]}, optional "vault":"Name". Dann ist projekte eine Liste {name,path,…Eigenschaften}, z. B. table{rows:"=projekte"} oder "=len(filter(projekte, p => p.status == 'offen'))". Erfinde keine Werte.
Beispiel:
\`\`\`vault-ui
{"title":"Sparrechner","state":{"rate":200,"jahre":15},"computed":{"end":"=fv(0.05/12, jahre*12, rate, 0)"},
"body":[{"type":"slider","var":"rate","label":"Sparrate / Monat","min":0,"max":1000,"step":25,"unit":"€"},
{"type":"slider","var":"jahre","label":"Jahre","min":1,"max":40},
{"type":"metric","label":"Endwert nach {{jahre}} Jahren","value":"=end","format":"currency"},
{"type":"chart","kind":"line","x":"=range(0, jahre + 1)","series":[{"label":"Guthaben","values":"=map(range(0, jahre + 1), j => fv(0.05/12, j*12, rate, 0))"}],"format":"currency"},
{"type":"button","label":"Bewerten lassen","action":"send"}]}
\`\`\``;

const APP_PROMPT = `## Mini-Apps
Für Animationen, Spiele, Simulationen, Zeichnen (Canvas) und Lernübungen, die vault-ui nicht kann – alles andere (Rechner, Checklisten, Formulare, Pläne, Quiz, Lernkarten, einfache Timer) geht mit vault-ui. Punkte einer Übung: vault.state.set({score,total}). Schreib einen Codeblock \`\`\`vault-app (nie \`\`\`html) mit einer vollständigen HTML-Seite (CSS und JavaScript inline) und einem kurzen <title>; die Karte zeigt ihn schon, also keine eigene Überschrift mit demselben Text. Sie läuft abgeschottet ohne Netz: fetch, externe Skripte, Schriften und Bilder funktionieren nicht, ebenso localStorage, alert, prompt und confirm. Verfügbar ist window.vault: vault.send(daten, text) schickt dir Ergebnisse als neue Nachricht; vault.state.get() liefert synchron den gespeicherten Stand (oder null), vault.state.set(objekt) speichert ihn. Keine eigenen Grundfarben: Farben über CSS-Variablen (--text, --text-muted, --bg, --bg-secondary, --bg-elevated, --border, --accent), dann passt hell/dunkel. Kein 100vh (die Höhe passt sich dem Inhalt an). Tasten zur Steuerung mit preventDefault(), sonst scrollt die Seite. Vault-Daten (nur lesend) nur, wenn deklariert: <script type="application/json" id="vault-data">{"p":{"base":"X.base"}}</script> (oder {"query":"tag:#x","props":[…]}) → vault.data.p ist eine Liste {name,path,…}.`;

const ASK_PROMPT = 'Das Werkzeug ask_user (kurzes Formular) nur, wenn ohne die Angabe keine sinnvolle Antwort möglich ist (z. B. Reiseziel oder Zeitraum fehlen ganz). Kannst du sinnvolle Annahmen treffen, triff sie und nenne sie; bei Rechnern und Ansichten baust du unsichere Werte als Regler oder Eingabe ein, statt nachzufragen. Höchstens einmal pro Antwort.';

/** For small context windows (< 16k tokens): the essentials in a few lines. */
const UI_PROMPT_COMPACT = `## Interaktive Ansichten
Hilft ein Rechner, Diagramm, eine Checkliste oder ein Formular mehr als Text, schreib einen Codeblock \`\`\`vault-ui mit JSON: {"title":"…","state":{"x":1},"computed":{"y":"=x*2"},"body":[…]}. Bausteine ("type"): text, metric{label,value}, slider{var,label,min,max}, number{var}, select{var,options}, toggle{var,label}, checklist{var,items}, chart{kind:line|bar|pie,x,series:[{label,values}]}, table{columns,rows}, button{label,action:"send"}, quiz{mode:"step",questions:[{question,options,answer}|{type:"input"|"truefalse"|"cloze"|"order"|"match",…}]}, flashcard{cards:[{front,back}]}, timer{seconds}, list{var,items}; Anordnen mit row/stack und "children". Formeln beginnen mit "=" (range(a,b), map(liste, x => …), round, fixed, len, sum) – keine JavaScript-Methoden. In Texten {{Formel}}. table.rows ist eine Liste von Listen. "send" schickt dir die Werte. Vault-Daten: "data":{"p":{"base":"X.base"}} oder {"query":"tag:#x"} → p ist eine Liste {name,path,…}.`;

const APP_PROMPT_COMPACT = `## Mini-Apps
Für Spiele, Animationen, Simulationen, Lernübungen (Quiz/Lernkarten/Timer: vault-ui): Codeblock \`\`\`vault-app (nie html) mit vollständigem HTML (inline, ohne Netz) und kurzem <title>. Kein localStorage/alert. vault.send(daten, text) schickt dir Ergebnisse, vault.state.get() (synchron)/set(obj) speichert den Stand.`;

/** `vault.ai.ask` (2.20): only when the admin and the user allow mini apps to ask the AI. */
const APP_ASK_PROMPT = 'Braucht die App neue Inhalte zur Laufzeit (Quizfragen, Bewertung freier Antworten, Rollenspiel): await vault.ai.ask(frage, {json: Beispiel oder Schema, model: "schnell"|"standard"|"stark", system, data: "p"}) liefert Text bzw. geprüftes JSON (der Nutzer stimmt einmal zu; höchstens 10 Fragen pro Minute) – Fehler mit try/catch abfangen und dann einen festen Inhalt zeigen.';

const APP_ASK_PROMPT_COMPACT = 'await vault.ai.ask(frage, {json: Beispiel}) fragt die KI (Text bzw. JSON; try/catch).';

const LIVE_NOTE = 'Im Sprachgespräch: Eine Ansicht erscheint auf dem Bildschirm des Nutzers. Beschreibe sie in einem Satz, lies keine Zahlenreihen vor.';

/** The paragraph for the system prompt (null when both are off). Independent of tools: also models without tools get it. */
export function uiPrompt(kinds: { ui: boolean; apps: boolean; appsAi?: boolean }, opts: { spoken?: boolean; ask?: boolean; compact?: boolean } = {}): string | null {
  if (!kinds.ui && !kinds.apps) return null;
  const c = !!opts.compact;
  return [kinds.ui && (c ? UI_PROMPT_COMPACT : UI_PROMPT), kinds.apps && (c ? APP_PROMPT_COMPACT : APP_PROMPT), kinds.apps && kinds.appsAi && (c ? APP_ASK_PROMPT_COMPACT : APP_ASK_PROMPT), kinds.ui && opts.ask && ASK_PROMPT, opts.spoken && LIVE_NOTE].filter(Boolean).join('\n\n');
}

type AskOutcome = { values: Record<string, UiValue> } | { skipped: true } | 'timeout' | 'aborted';

/** Questions of `ask_user` waiting for the user, by answer (one at a time per answer). */
export class UiAnswers {
  private waiting = new Map<string, { userId: string; id: string; finish: (o: AskOutcome) => void }>();

  wait(messageId: string, userId: string, id: string, signal: AbortSignal, timeoutMs: number): Promise<AskOutcome> {
    return new Promise((resolve) => {
      const finish = (o: AskOutcome) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (this.waiting.get(messageId)?.id === id) this.waiting.delete(messageId);
        resolve(o);
      };
      const onAbort = () => finish('aborted');
      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(messageId, { userId, id, finish });
      if (signal.aborted) onAbort();
    });
  }

  /** The user answered; false when nothing of theirs waits for this question. */
  answer(userId: string, messageId: string, id: string, outcome: { values: Record<string, UiValue> } | { skipped: true }): boolean {
    const w = this.waiting.get(messageId);
    if (!w || w.userId !== userId || w.id !== id) return false;
    w.finish(outcome);
    return true;
  }
}

/** The fields the model asked for, cleaned (unknown or broken ones are left out). */
export function askFields(raw: unknown): AiAskField[] {
  if (!Array.isArray(raw)) return [];
  const out: AiAskField[] = [];
  const ids = new Set<string>();
  for (const f of raw.slice(0, ASK_FIELDS_MAX)) {
    const r = aiAskFieldSchema.safeParse(f);
    if (!r.success || ids.has(r.data.id)) continue;
    const field = { ...r.data };
    if (field.type === 'choice' && !field.options?.length) field.type = 'text';
    ids.add(field.id);
    out.push(field);
  }
  return out;
}

/** Only the answers to the fields asked for, in their type. */
export function askValues(fields: AiAskField[], values: Record<string, unknown>): Record<string, UiValue> {
  const out: Record<string, UiValue> = {};
  for (const f of fields) {
    const v = values[f.id];
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'choice') {
      const list = (Array.isArray(v) ? v : [v]).map(String).filter((x) => f.options?.includes(x));
      if (list.length) out[f.id] = f.multi ? list : list[0];
    } else if (f.type === 'number') {
      const n = Number(v);
      if (Number.isFinite(n)) out[f.id] = n;
    } else if (f.type === 'toggle') out[f.id] = v === true || v === 'true';
    else out[f.id] = String(v).slice(0, 2000);
  }
  return out;
}

export interface AskToolDeps extends UiSwitches {
  answers: UiAnswers;
  /** Stores the card with the answer (so it survives a reload). */
  patch: (messageId: string, ask: AiPendingAsk) => void;
}

/** The tool source `ask_user` (with the switch "Interaktive Ansichten"). */
export function askToolSource(deps: AskToolDeps): ToolSource {
  return {
    tools(ctx) {
      if (!uiKinds(deps, ctx.user, ctx.options.tools).ui) return { tools: [] };
      const entry: ToolEntry = {
        name: 'ask_user',
        source: 'ui',
        sourceName: 'Rückfrage',
        tool: 'ask_user',
        description: 'Zeigt dem Nutzer ein kurzes Formular und wartet auf seine Antwort, bevor du weitermachst. Nur wenn wichtige Angaben fehlen.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Kurze Überschrift, z. B. „Kurze Rückfrage“' },
            fields: {
              type: 'array',
              description: `1 bis ${ASK_FIELDS_MAX} Felder`,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Schlüssel der Antwort (a-z, 0-9, _)' },
                  label: { type: 'string', description: 'Die Frage' },
                  type: { type: 'string', enum: ['choice', 'text', 'number', 'toggle', 'date'] },
                  options: { type: 'array', items: { type: 'string' }, description: 'Antworten zur Auswahl (bei choice)' },
                  multi: { type: 'boolean', description: 'Mehrere Antworten möglich (bei choice)' },
                  required: { type: 'boolean' },
                  placeholder: { type: 'string' },
                },
                required: ['id', 'label', 'type'],
              },
            },
          },
          required: ['fields'],
        },
        approval: 'auto',
        mode: 'tool',
        timeoutMs: ASK_WAIT_MS + 10_000,
        async *run(args, run) {
          const fields = askFields(args.fields);
          if (!fields.length) return { text: 'Keine gültigen Felder angegeben (id, label, type).', isError: true };
          const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 200) : 'Kurze Rückfrage';
          const ask: AiPendingAsk = { id: `ask-${newId().slice(0, 12)}`, title, fields };
          run.extra.pendingAsk = ask;
          deps.patch(run.messageId, ask);
          yield { type: 'ask', ask };
          yield { type: 'status', phase: 'approval', tool: 'ask_user' };
          const outcome = await deps.answers.wait(run.messageId, run.user.id, ask.id, run.signal, ASK_WAIT_MS);
          if (outcome === 'aborted') throw new Error('Abgebrochen');
          const done: AiPendingAsk = outcome === 'timeout' || 'skipped' in outcome ? { ...ask, skipped: true, answer: null } : { ...ask, answer: askValues(fields, outcome.values) };
          run.extra.pendingAsk = done;
          deps.patch(run.messageId, done);
          yield { type: 'ask', ask: done };
          if (done.skipped)
            return {
              text: outcome === 'timeout' ? 'Der Nutzer hat nicht geantwortet. Triff sinnvolle Annahmen, nenne sie kurz und antworte.' : 'Der Nutzer hat die Rückfrage übersprungen. Triff sinnvolle Annahmen, nenne sie kurz und antworte.',
              summary: 'Übersprungen',
            };
          const lines = fields.map((f) => `${f.label}: ${done.answer?.[f.id] === undefined ? '(keine Angabe)' : JSON.stringify(done.answer[f.id])}`);
          return { text: `Antworten des Nutzers:\n${lines.join('\n')}`, summary: 'Beantwortet' };
        },
      };
      return { tools: [entry] };
    },
  };
}
