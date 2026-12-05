import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { AiToolSwitches, UserDTO } from '@vault/shared';
import type { Sandbox, SandboxFile } from './sandbox.js';
import type { ToolEntry, ToolResult, ToolSource } from './tools.js';
import { sniffImageType } from '../avatars.js';
import { TOOL_FILES_MAX } from './file-store.js';

/**
 * Running code of the model in the sandbox (2.14.0 follow-up, `run_code`): Python or bash, no network, each run with
 * the user's OK. The chat's attachments lie read-only under ./dateien/; files the code leaves in its folder stay with
 * the chat (its workspace) for the next runs and come back as attachments of the answer when they are new or changed.
 */

/** Characters of stdout/stderr given to the model and kept with the step. */
const OUTPUT_MAX = 12_000;
const STEP_OUTPUT_MAX = 4000;
/** A chat's workspace: what is kept between runs. */
const WORKSPACE_MAX_BYTES = 20 * 1024 * 1024;
const WORKSPACE_MAX_FILES = 100;
const INPUTS_MAX_BYTES = 30 * 1024 * 1024;
/** Longest code of one run (2.23.0: was 100 000). */
export const CODE_MAX = 1_000_000;
/** Characters of the code shown on the approval card and with the step. */
const CODE_SHOWN = 20_000;
/** Pictures of a run the model gets back to look at (2.23.0): at most this many, this many px on the long side. */
const MODEL_IMAGES = 3;
const MODEL_IMAGE_SIDE = 1024;

/** The folders of the chats' workspaces (`DATA_DIR/ai-work/<chat id>/`). */
export class ChatWorkspaces {
  constructor(readonly dir: string) {}

  private folder(chatId: string): string {
    if (!/^[\w-]{1,64}$/.test(chatId)) throw new Error('Ungültige Chat-Id');
    return path.join(this.dir, chatId);
  }

  /** The files of a chat's workspace (relative paths). */
  read(chatId: string): SandboxFile[] {
    const root = this.folder(chatId);
    const out: SandboxFile[] = [];
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) out.push({ path: path.relative(root, full).split(path.sep).join('/'), data: fs.readFileSync(full) });
      }
    };
    walk(root);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  list(chatId: string): { path: string; size: number }[] {
    return this.read(chatId).map((f) => ({ path: f.path, size: f.data.length }));
  }

  /**
   * The folder after a run: `files` is its new content. When the runner could not send everything (`partial`),
   * files it left out stay as they were.
   */
  replace(chatId: string, files: { path: string; data: Buffer }[], partial = false) {
    const root = this.folder(chatId);
    const keep = partial ? this.read(chatId).filter((old) => !files.some((f) => f.path === old.path)) : [];
    const next = [...files.map((f) => ({ path: f.path, data: f.data as Buffer | Uint8Array })), ...keep];
    const tmp = `${root}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(tmp, { recursive: true });
    let bytes = 0;
    let count = 0;
    for (const f of next) {
      const rel = safeRel(f.path);
      if (!rel || count >= WORKSPACE_MAX_FILES || bytes + f.data.length > WORKSPACE_MAX_BYTES) continue;
      const target = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.data);
      bytes += f.data.length;
      count++;
    }
    fs.rmSync(root, { recursive: true, force: true });
    if (count) fs.renameSync(tmp, root);
    else fs.rmSync(tmp, { recursive: true, force: true });
  }

  remove(chatId: string) {
    fs.rmSync(this.folder(chatId), { recursive: true, force: true });
  }

  copy(from: string, to: string) {
    const src = this.folder(from);
    if (fs.existsSync(src)) fs.cpSync(src, this.folder(to), { recursive: true });
  }

  /** Removes the folders of chats that are gone (deleted users, retention, "delete all"). */
  sweep(exists: (chatId: string) => boolean) {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) if (n.includes('.tmp-') || !exists(n)) fs.rmSync(path.join(this.dir, n), { recursive: true, force: true });
  }
}

/** A relative path without `..`, absolute parts or the input folder (`dateien/` is the chat's files, not the workspace). */
export function safeRel(raw: string): string | null {
  const parts = raw.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (!parts.length || parts.some((p) => p === '..' || p.includes('\0')) || raw.startsWith('/') || parts[0] === 'dateien') return null;
  return parts.join('/');
}

export interface CodeToolDeps {
  sandbox: Sandbox;
  workspaces: ChatWorkspaces;
  /** Admin switch and approval rule. */
  settings: () => { enabled: boolean; approval: 'ask' | 'auto' };
  /** The user's default for the switch in the input. */
  userDefault: (user: UserDTO) => boolean;
  /** The chat's attachments of this user (original bytes where kept). */
  chatFiles: (user: UserDTO, chatId: string) => { name: string; data: Buffer }[];
  /** Names of the files already under the answer (pictures of a helper or the provider, 2.32 F-20). */
  answerFiles?: (messageId: string) => string[];
}

/** Whether a built-in tool is on for this question: the switch of the question, else the user's default. */
export const switchOn = (tools: AiToolSwitches | undefined, key: keyof AiToolSwitches, fallback: boolean) => tools?.[key] ?? fallback;

/** The tool source `run_code` (only while the sandbox answers). */
export function codeToolSource(deps: CodeToolDeps): ToolSource {
  return {
    async tools(ctx) {
      const s = deps.settings();
      if (!s.enabled || !switchOn(ctx.options.tools, 'code', deps.userDefault(ctx.user))) return { tools: [] };
      const status = await deps.sandbox.status();
      if (!status.ok) return { tools: [], hint: 'Code kann hier gerade nicht ausgeführt werden (die Sandbox ist nicht erreichbar). Rechne bzw. löse Aufgaben ohne Code oder sag das dem Nutzer.' };
      const inputs = deps.chatFiles(ctx.user, ctx.chatId);
      const workspace = deps.workspaces.list(ctx.chatId);
      const pkgs = (status.packages ?? []).filter((p) => KNOWN_PACKAGES.has(p));
      const entry: ToolEntry = {
        name: 'run_code',
        source: 'code',
        sourceName: 'Sandbox',
        tool: 'run_code',
        description:
          'Führt Python- oder Bash-Code in einer Sandbox ohne Netz aus und liefert Ausgabe (stdout/stderr) und neue Dateien. Nutze es zum Rechnen, für Datenanalyse, Diagramme und zum Umwandeln von Dateien. Der Nutzer erlaubt jeden Lauf vorher (er sieht den Code).',
        parameters: {
          type: 'object',
          properties: {
            language: { type: 'string', enum: ['python', 'bash'], description: 'Sprache (Standard: python)' },
            code: { type: 'string', description: 'Vollständiger Code. Ergebnisse mit print ausgeben; Dateien im aktuellen Ordner speichern.' },
          },
          required: ['code'],
        },
        approval: s.approval === 'auto' ? 'auto' : 'ask',
        mode: 'run',
        grantKey: () => 'run_code',
        codeOf: (args) =>
          typeof args.code === 'string'
            ? { language: args.language === 'bash' ? 'bash' : 'python', text: args.code.slice(0, CODE_SHOWN), ...(args.code.length > CODE_SHOWN ? { length: args.code.length } : {}) }
            : undefined,
        timeoutMs: 130_000,
        async *run(args, run) {
          const language = args.language === 'bash' ? 'bash' : 'python';
          const code = typeof args.code === 'string' ? args.code : '';
          if (!code.trim()) return { text: 'Kein Code angegeben.', isError: true };
          if (code.length > CODE_MAX) return codeTooLong(code.length);
          const script = language === 'bash' ? 'main.sh' : 'main.py';
          let budget = INPUTS_MAX_BYTES;
          const files = deps.chatFiles(run.user, run.chatId).filter((f) => (budget -= f.data.length) >= 0);
          const r = await deps.sandbox.run(
            { files: [{ path: script, data: Buffer.from(code, 'utf8') }], script, args: [], stdin: '', timeoutMs: 120_000, workspace: deps.workspaces.read(run.chatId), inputs: files.map((f) => ({ path: f.name, data: f.data })) },
            run.signal,
          );
          deps.workspaces.replace(run.chatId, r.outputs.map((o) => ({ path: o.path, data: o.data })), r.truncated);
          const made = r.outputs.filter((o) => o.changed);
          const images = await modelImages(made);
          const cut = (t: string, max: number) => (t.length > max ? `${t.slice(0, max)}\n[… gekürzt]` : t);
          const out = [r.stdout.trim() && cut(r.stdout.trimEnd(), OUTPUT_MAX), r.stderr.trim() && `stderr:\n${cut(r.stderr.trimEnd(), OUTPUT_MAX)}`].filter(Boolean).join('\n\n');
          const lines = [
            r.timedOut ? 'Der Code wurde nach Zeitüberschreitung (120 s) abgebrochen.' : `Exit-Code ${r.exitCode}.`,
            out || 'Keine Ausgabe.',
            made.length
              ? `Neue bzw. geänderte Dateien im Arbeitsordner: ${made.map((o) => o.path).join(', ')}. Sie hängen vorläufig unter der Antwort; mit show_files legst du am Ende fest, welche der Nutzer dort sieht.`
              : '',
            images.length ? `Verkleinert beigefügt, damit du sie prüfen kannst (falls du Bilder sehen kannst): ${images.map((i) => i.path).join(', ')}.` : '',
          ].filter(Boolean);
          return {
            text: lines.join('\n\n'),
            isError: r.timedOut || r.exitCode !== 0,
            summary: r.timedOut ? 'Zeitüberschreitung' : made.length ? `Exit ${r.exitCode} · ${made.length === 1 ? made[0].path : `${made.length} Dateien`}` : `Exit ${r.exitCode}`,
            output: cut(out, STEP_OUTPUT_MAX),
            files: made.map((o) => ({ name: o.path.split('/').pop() ?? o.path, data: o.data, path: o.path })),
            ...(images.length ? { images: images.map(({ mime, base64 }) => ({ mime, base64 })) } : {}),
          };
        },
      };
      const show: ToolEntry = {
        name: 'show_files',
        source: 'code',
        sourceName: 'Sandbox',
        tool: 'show_files',
        description:
          'Legt fest, welche Dateien aus dem Arbeitsordner (von run_code) der Nutzer unter deiner Antwort sieht, z. B. nur das fertige Diagramm. Andere Dateien bleiben im Arbeitsordner, erscheinen aber nicht unter der Antwort. Rufe es am Ende auf, wenn du mit run_code Dateien erzeugt hast; eine leere Liste zeigt keine.',
        parameters: {
          type: 'object',
          properties: {
            paths: { type: 'array', items: { type: 'string' }, description: 'Relative Pfade im Arbeitsordner, z. B. ["diagramm.png", "bericht.csv"]' },
          },
          required: ['paths'],
        },
        // Only shows what is already in the chat's workspace: no approval, also in runs without the user.
        approval: 'auto',
        mode: 'tool',
        timeoutMs: 30_000,
        async *run(args, run) {
          return pickFiles(deps.workspaces, run.chatId, showFilesArg(args), deps.answerFiles?.(run.messageId) ?? []);
        },
      };
      const hint = [
        `Du kannst mit run_code Python 3${status.python ? ` (${status.python})` : ''} oder Bash in einer Sandbox ohne Internet ausführen – zum Rechnen, für Datenanalyse, Tabellen und Diagramme. Rechne Zahlen damit statt im Kopf, wenn Genauigkeit zählt.`,
        pkgs.length ? `Installierte Pakete u. a.: ${pkgs.join(', ')}. Nichts nachinstallieren (kein Netz).` : 'Nichts nachinstallieren (kein Netz).',
        'Speichere Dateien (Diagramme als PNG, Tabellen als CSV/XLSX) im aktuellen Ordner. Dateien bleiben im Chat für spätere Läufe erhalten, Variablen nicht – jeder Lauf ist ein neues Programm.',
        'Bilder, die ein Lauf erzeugt oder ändert, bekommst du verkleinert im Ergebnis zurück und kannst sie dort prüfen. Zwischen- oder Prüfbilder sind in Ordnung; rufe aber am Ende show_files mit den Dateien auf, die der Nutzer als Ergebnis sehen soll (z. B. nur das fertige Diagramm). Ohne show_files sieht er alle neuen Dateien der Antwort.',
        inputs.length ? `Dateien des Nutzers in diesem Chat (nur lesbar unter dateien/): ${inputs.map((f) => `dateien/${f.name}`).join(', ')}.` : '',
        workspace.length ? `Im Arbeitsordner liegen schon: ${workspace.slice(0, 30).map((f) => f.path).join(', ')}${workspace.length > 30 ? ' …' : ''}.` : '',
        'Zeige dem Nutzer am Ende das Ergebnis in Worten; den Code selbst sieht er bereits. Nenne erzeugte Dateien mit ihrem genauen Namen (z. B. bericht.csv): Der Nutzer kann den Namen anklicken und die Datei herunterladen.',
      ].filter(Boolean);
      return { tools: [entry, show], hint: hint.join('\n') };
    },
  };
}

/** A run whose code is too long: what to do instead (to the model, German like the other tool results). */
export function codeTooLong(length: number): ToolResult {
  const n = (x: number) => x.toLocaleString('de-DE');
  return {
    text: `Der Code ist zu lang (${n(length)} Zeichen, höchstens ${n(CODE_MAX)}). Schreib große Daten nicht in den Code: Speichere sie in Dateien im Arbeitsordner und lies sie von dort, und arbeite in mehreren kleineren Läufen (Dateien bleiben zwischen den Läufen erhalten).`,
    isError: true,
    summary: 'Code zu lang',
  };
}

/** Pictures among the made files, made small for the model (JPEG, at most MODEL_IMAGES). */
async function modelImages(files: { path: string; data: Buffer }[]): Promise<{ path: string; mime: string; base64: string }[]> {
  const out: { path: string; mime: string; base64: string }[] = [];
  for (const f of files) {
    if (out.length >= MODEL_IMAGES) break;
    const gif = f.data.length >= 6 && /^GIF8[79]a$/.test(f.data.toString('ascii', 0, 6));
    if (!sniffImageType(f.data) && !gif) continue;
    try {
      const data = await sharp(f.data, { limitInputPixels: 50_000_000 })
        .rotate()
        .resize(MODEL_IMAGE_SIDE, MODEL_IMAGE_SIDE, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 80 })
        .toBuffer();
      out.push({ path: f.path, mime: 'image/jpeg', base64: data.toString('base64') });
    } catch {
      // Not readable as a picture: only named.
    }
  }
  return out;
}

/**
 * The list of `show_files` (2.25, R3-O01): small Ollama models (ministral-3) name the key `files`, `path` or `file`
 * instead of `paths`; taken as well, `paths` first. Anything else stays missing (the error tells the model the key).
 */
export function showFilesArg(args: Record<string, unknown>): unknown {
  for (const key of ['paths', 'files', 'path', 'file']) if (args[key] !== undefined) return args[key];
  return undefined;
}

/**
 * `show_files` (2.23.0): checks the paths against the chat's workspace. Only relative paths of files that are in it
 * (no `..`, not under dateien/, no links – the workspace holds only regular files), at most TOOL_FILES_MAX.
 */
export function pickFiles(workspaces: ChatWorkspaces, chatId: string, raw: unknown, attached: string[] = []): ToolResult {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
  if (!list) return { text: 'paths fehlt: Gib eine Liste relativer Pfade im Arbeitsordner an, z. B. ["diagramm.png"].', isError: true };
  if (list.length > TOOL_FILES_MAX) return { text: `Zu viele Dateien (höchstens ${TOOL_FILES_MAX}).`, isError: true };
  const bad = list.filter((p) => typeof p !== 'string' || !safeRel(p));
  if (bad.length) return { text: `Ungültiger Pfad: ${bad.map((p) => JSON.stringify(p)).join(', ').slice(0, 300)}. Erlaubt sind nur relative Pfade im Arbeitsordner (ohne .., nicht unter dateien/).`, isError: true, summary: 'Ungültiger Pfad' };
  const files = new Map(workspaces.read(chatId).map((f) => [f.path, f]));
  const all = [...new Set(list.map((p) => safeRel(p as string)!))];
  // Pictures already under the answer (a helper's, 2.32 F-20) need no show_files: found, nothing to do for them.
  const already = all.filter((p) => !files.has(p) && attachedAs(p, attached));
  const wanted = all.filter((p) => !already.includes(p));
  const missing = wanted.filter((p) => !files.has(p));
  if (missing.length) {
    const have = [...files.keys()];
    return {
      text: `Nicht im Arbeitsordner: ${missing.join(', ')}. ${have.length ? `Vorhanden: ${have.slice(0, 30).join(', ')}${have.length > 30 ? ' …' : ''}.` : 'Der Arbeitsordner ist leer.'}`,
      isError: true,
      summary: 'Datei nicht gefunden',
    };
  }
  const shown = [...wanted, ...already];
  const note = already.length ? ` Schon unter der Antwort (dafür ist show_files nicht nötig): ${already.join(', ')}.` : '';
  return {
    text: (wanted.length ? `Unter der Antwort erscheinen jetzt: ${wanted.join(', ')}. Andere Dateien bleiben im Arbeitsordner.` : already.length ? 'Aus dem Arbeitsordner erscheinen keine weiteren Dateien.' : 'Unter der Antwort erscheinen keine Dateien aus dem Arbeitsordner.') + note,
    summary: shown.length === 1 ? shown[0] : shown.length ? `${shown.length} Dateien` : 'Keine Dateien',
    show: wanted.map((p) => ({ path: p, data: Buffer.from(files.get(p)!.data) })),
  };
}

/** A name the model gave matches a file under the answer: the same name, or the same stem with another picture extension. */
function attachedAs(p: string, attached: string[]): boolean {
  const base = p.split('/').pop()!.toLowerCase();
  const stem = (n: string) => n.toLowerCase().replace(/\.(png|jpe?g|webp|gif|bmp|avif)$/, '');
  return attached.some((a) => a.toLowerCase() === base || (stem(a) !== a.toLowerCase() && stem(base) !== base && stem(a) === stem(base)));
}

/** Packages worth naming to the model (of the sandbox image). */
const KNOWN_PACKAGES = new Set(['pandas', 'numpy', 'matplotlib', 'openpyxl', 'python-docx', 'python-pptx', 'pypdf', 'pillow', 'reportlab', 'markdown', 'scipy', 'sympy']);
