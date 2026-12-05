import type { AiSkillDetail, AiSkillDTO, AiToolSwitches, UserDTO } from '@vault/shared';
import type { UserService } from '../users.js';
import type { SkillService } from './skills.js';
import type { Sandbox } from './sandbox.js';
import { fillArguments } from './skill-format.js';
import type { ToolEntry, ToolSource } from './tools.js';

/**
 * Skills for the model (2.14): what a /name call puts into the prompt, and the tools with which the model loads a
 * fitting skill itself (progressive disclosure: first only names and descriptions, the instructions on demand).
 */

/** Characters of a skill's text files given along when the model has no tools to read them. */
const INLINE_FILES_MAX = 40_000;
/** Characters of one file read by the model. */
const READ_MAX = 50_000;

const kb = (n: number) => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);

/** Text of a file, or null when it is binary. */
export function textOf(data: Buffer): string | null {
  if (data.includes(0)) return null;
  const text = data.toString('utf8');
  return text.includes('�') ? null : text;
}

/** The list of a skill's files for the model. */
function fileList(skill: AiSkillDTO): string {
  return skill.files.map((f) => `${f.path} (${kb(f.size)})`).join(', ');
}

/**
 * The block of a skill called with /name: its instructions with `$ARGUMENTS` filled in, the list of its files and
 * how to get at them (tools), or the text files themselves when the model has no tools.
 */
export function skillBlock(skills: SkillService, skill: AiSkillDetail, args: string, tools: { read: boolean; run: boolean }): string {
  const lines = [`Der Nutzer hat den Skill „${skill.name}“ aufgerufen (${skill.description.replace(/\s+/g, ' ').slice(0, 300)}). Befolge seine Anweisungen für diese Aufgabe:`];
  lines.push(`<skill name="${skill.name}">\n${fillArguments(skill.body, args)}\n</skill>`);
  if (skill.files.length) {
    if (tools.read) lines.push(`Dateien des Skills: ${fileList(skill)}. Lies sie bei Bedarf mit read_skill_file (skill "${skill.name}", path).`);
    else {
      // No tools (Claude plan, models without function calling): the readable files ride along, as far as they fit.
      let room = INLINE_FILES_MAX;
      const parts: string[] = [];
      for (const f of skill.files) {
        if (f.path.startsWith('scripts/') || f.size > room) continue;
        const text = textOf(skills.readFile(skill.id, f.path));
        if (text === null) continue;
        parts.push(`<datei skill="${skill.name}" pfad="${f.path}">\n${text}\n</datei>`);
        room -= text.length;
      }
      if (parts.length) lines.push(`Dateien des Skills:\n${parts.join('\n\n')}`);
    }
    if (skill.hasScripts) lines.push(tools.run ? 'Skripte unter scripts/ führst du mit run_skill_script aus (der Nutzer erlaubt das vorher).' : 'Skripte des Skills können hier nicht ausgeführt werden; beschreibe stattdessen, was zu tun ist, oder löse die Aufgabe ohne sie.');
  }
  return lines.join('\n');
}

export interface SkillToolDeps {
  skills: SkillService;
  users: UserService;
  sandbox: Sandbox;
  enabled: () => boolean;
}

/** Characters of a script's output given to the model. */
const OUTPUT_MAX = 12_000;

/** The tool source of skills: `load_skill`, `read_skill_file` and – with a sandbox – `run_skill_script`. */
export function skillToolSource(deps: SkillToolDeps): ToolSource & { invoked: (user: UserDTO, ids: string[]) => AiSkillDetail[] } {
  const pool = (user: UserDTO, invoked: string[], tools?: AiToolSwitches) => {
    // The switch of the question wins over the user's default.
    const auto = tools?.skills ?? deps.users.userSettings(user.id).ai.skillsAuto !== false;
    const offered = auto ? deps.skills.active(user) : [];
    const called = deps.skills.usable(user, invoked);
    const all = new Map<string, AiSkillDTO>();
    for (const s of [...called, ...offered]) if (!all.has(s.name)) all.set(s.name, s);
    return { offered, all };
  };
  return {
    invoked: (user, ids) => deps.skills.usable(user, ids),
    async tools(ctx) {
      if (!deps.enabled()) return { tools: [] };
      const { offered, all } = pool(ctx.user, ctx.skills ?? [], ctx.options.tools);
      if (!all.size) return { tools: [] };
      const find = (name: unknown) => {
        const s = typeof name === 'string' ? all.get(name.trim()) : undefined;
        return s ? deps.skills.byName(ctx.user, s.name) : null;
      };
      const names = [...all.keys()];
      const tools: ToolEntry[] = [];
      if (offered.length) {
        tools.push({
          name: 'load_skill',
          source: 'skills',
          sourceName: 'Skills',
          tool: 'load_skill',
          description: 'Lädt die Anleitung eines Skills (aus der Liste im System-Prompt), wenn er zur Aufgabe passt. Befolge sie danach.',
          parameters: { type: 'object', properties: { name: { type: 'string', enum: offered.map((s) => s.name), description: 'Name des Skills' } }, required: ['name'] },
          approval: 'auto',
          mode: 'tool',
          async *run(args) {
            const skill = find(args.name);
            if (!skill) return { text: `Diesen Skill gibt es nicht. Verfügbar: ${names.join(', ')}.`, isError: true };
            const files = skill.files.length ? `\n\nDateien des Skills: ${fileList(skill)}. Lies sie bei Bedarf mit read_skill_file.` : '';
            return { text: `<skill name="${skill.name}">\n${skill.body}\n</skill>${files}`, summary: `Skill „${skill.name}“ geladen` };
          },
        });
      }
      if ([...all.values()].some((s) => s.files.length)) {
        tools.push({
          name: 'read_skill_file',
          source: 'skills',
          sourceName: 'Skills',
          tool: 'read_skill_file',
          description: 'Liest eine Datei eines Skills (z. B. references/…, Vorlagen), wenn seine Anleitung darauf verweist.',
          parameters: {
            type: 'object',
            properties: { skill: { type: 'string', enum: names, description: 'Name des Skills' }, path: { type: 'string', description: 'Pfad im Skill, z. B. references/forms.md' } },
            required: ['skill', 'path'],
          },
          approval: 'auto',
          mode: 'tool',
          async *run(args) {
            const skill = find(args.skill);
            if (!skill) return { text: `Diesen Skill gibt es nicht. Verfügbar: ${names.join(', ')}.`, isError: true };
            const rel = String(args.path ?? '').replace(/^\.?\//, '');
            const file = skill.files.find((f) => f.path === rel);
            if (!file) return { text: `Datei „${rel}“ gibt es im Skill „${skill.name}“ nicht. Vorhanden: ${fileList(skill) || 'keine'}.`, isError: true };
            const text = textOf(deps.skills.readFile(skill.id, file.path));
            if (text === null) return { text: `„${rel}“ ist keine Textdatei (${kb(file.size)}).`, isError: true };
            const cut = text.length > READ_MAX ? `${text.slice(0, READ_MAX)}\n\n[… gekürzt]` : text;
            return { text: `<datei skill="${skill.name}" pfad="${rel}">\n${cut}\n</datei>`, summary: `${skill.name}/${rel} gelesen` };
          },
        });
      }
      const withScripts = [...all.values()].filter((s) => s.hasScripts);
      if (withScripts.length && (await deps.sandbox.status()).ok) {
        const scriptsOf = (s: AiSkillDTO) => s.files.filter((f) => f.path.startsWith('scripts/')).map((f) => f.path);
        tools.push({
          name: 'run_skill_script',
          source: 'skills',
          sourceName: 'Skills',
          tool: 'run_skill_script',
          description:
            'Führt ein Skript eines Skills (scripts/…) in einer Sandbox ohne Netz aus, wenn seine Anleitung das vorsieht. Der Nutzer erlaubt das vorher. Das Skript läuft in einem leeren Ordner; was es dort ablegt, bekommt der Nutzer als Datei. Die Dateien des Skills liegen unter $SKILL_DIR.',
          parameters: {
            type: 'object',
            properties: {
              skill: { type: 'string', enum: withScripts.map((s) => s.name), description: 'Name des Skills' },
              script: { type: 'string', description: `Pfad des Skripts im Skill, z. B. ${scriptsOf(withScripts[0])[0] ?? 'scripts/run.py'}` },
              args: { type: 'array', items: { type: 'string' }, description: 'Argumente für das Skript' },
              stdin: { type: 'string', description: 'Eingabe für das Skript (optional)' },
            },
            required: ['skill', 'script'],
          },
          approval: 'ask',
          mode: 'run',
          // "Always allow" holds for the skill, not for every script of every skill.
          grantKey: (args) => `run_skill_script:${String(args.skill ?? '')}`,
          async *run(args, run) {
            const skill = find(args.skill);
            if (!skill) return { text: `Diesen Skill gibt es nicht. Verfügbar: ${withScripts.map((s) => s.name).join(', ')}.`, isError: true };
            const script = String(args.script ?? '').replace(/^\.?\//, '');
            if (!scriptsOf(skill).includes(script)) return { text: `Skript „${script}“ gibt es im Skill „${skill.name}“ nicht. Vorhanden: ${scriptsOf(skill).join(', ') || 'keine'}.`, isError: true };
            const argv = Array.isArray(args.args) ? args.args.map(String).slice(0, 50) : [];
            const r = await deps.sandbox.run({ files: deps.skills.files(skill.id), script, args: argv, stdin: typeof args.stdin === 'string' ? args.stdin.slice(0, 200_000) : '', timeoutMs: 120_000 }, run.signal);
            const cut = (t: string) => (t.length > OUTPUT_MAX ? `${t.slice(0, OUTPUT_MAX)}\n[… gekürzt]` : t);
            const made = r.outputs.map((o) => o.path);
            const lines = [
              r.timedOut ? 'Das Skript wurde nach Zeitüberschreitung abgebrochen.' : `Exit-Code ${r.exitCode}.`,
              r.stdout.trim() ? `stdout:\n${cut(r.stdout)}` : 'stdout: (leer)',
              r.stderr.trim() ? `stderr:\n${cut(r.stderr)}` : '',
              made.length ? `Erzeugte Dateien (der Nutzer sieht sie unter der Antwort): ${made.join(', ')}` : '',
            ].filter(Boolean);
            return {
              text: lines.join('\n\n'),
              isError: r.timedOut || r.exitCode !== 0,
              summary: r.timedOut ? 'Zeitüberschreitung' : made.length ? `Exit ${r.exitCode} · ${made.length === 1 ? made[0] : `${made.length} Dateien`}` : `Exit ${r.exitCode}`,
              files: r.outputs.map((o) => ({ name: o.path.split('/').pop() ?? o.path, data: o.data })),
            };
          },
        });
      }
      const hint = offered.length
        ? `Skills sind Anleitungen für bestimmte Aufgaben. Passt einer zur Aufgabe, lade ihn zuerst mit load_skill und befolge ihn; sonst antworte normal.\nVerfügbare Skills:\n${offered.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}`
        : null;
      return { tools, hint };
    },
  };
}
