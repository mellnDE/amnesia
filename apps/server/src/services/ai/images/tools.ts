import sharp from 'sharp';
import type { AiScheduleScope, AiServerSettings, AiStreamEvent, UserDTO } from '@vault/shared';
import type { Row } from '../../../db.js';
import { switchOn } from '../code-tools.js';
import type { ToolEntry, ToolResult, ToolSource } from '../tools.js';
import type { ImageService } from './service.js';
import type { ImageInput } from './types.js';

/**
 * Pictures for chat models (2.17.0): `image_generate` and `image_edit` call an image model the user may use (the
 * admin's default unless the model names another). This is how Claude, the Claude plan, Ollama and every other chat
 * model make pictures – the same way as the editor and the image models in the chat. Each call waits for the user's OK
 * unless the admin lets them run right away (they may cost money).
 */

export interface ImageToolDeps {
  settings: () => AiServerSettings['imageGen'];
  /** The user's default of the switch in the input. */
  userDefault: (user: UserDTO) => boolean;
  /** Image models the user may use, the default first. */
  models: (user: UserDTO) => Row[];
  images: ImageService;
  /** A picture of the chat by its file name (uploaded or made). */
  chatImage: (user: UserDTO, chatId: string, name: string) => (ImageInput & { id: string }) | null;
  /** A picture of a vault ("Vault/Pfad/bild.png"), with the user's rights. */
  /** A picture of a vault; `scope`: a scheduled task's run sees only inside it (2.24). */
  vaultImage?: (user: UserDTO, ref: string, scope?: AiScheduleScope) => Promise<ImageInput>;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A small copy for models that can see (they check the picture they made). */
async function preview(data: Buffer): Promise<{ mime: string; base64: string } | null> {
  const small = await sharp(data, { limitInputPixels: 100_000_000 }).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer().catch(() => null);
  return small ? { mime: 'image/jpeg', base64: small.toString('base64') } : null;
}

export function imageToolSource(deps: ImageToolDeps): ToolSource {
  return {
    tools(ctx) {
      const s = deps.settings();
      if (!s.enabled || !s.tool || !switchOn(ctx.options.tools, 'images', deps.userDefault(ctx.user))) return { tools: [] };
      const models = deps.models(ctx.user);
      if (!models.length) return { tools: [] };
      const names = models.map((m) => String(m.display_name || m.model_id));
      const def = models[0];
      const defCaps = deps.images.caps(def);
      const aspects = defCaps.aspects ?? ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'];
      // Without a named model: the first one that can do the job (editing needs a model that edits; a model that
      // only edits, e.g. a ComfyUI workflow with {{image}}, cannot make a picture from words alone).
      const fits = (m: Row, edit: boolean) => (edit ? deps.images.caps(m).edit : !deps.images.caps(m).requiresInput);
      const pick = (args: Record<string, unknown>, edit: boolean) => {
        const want = str(args.model, 200);
        return (want && models.find((m) => String(m.display_name || m.model_id) === want || m.model_id === want)) || models.find((m) => fits(m, edit)) || def;
      };
      const run = (edit: boolean) =>
        async function* (args: Record<string, unknown>, rc: Parameters<ToolEntry['run']>[1]): AsyncGenerator<AiStreamEvent, ToolResult> {
          const prompt = str(args.prompt, 32_000);
          if (!prompt) return { text: 'Es fehlt die Beschreibung des Bildes (prompt).', isError: true };
          const model = pick(args, edit);
          const inputs: (ImageInput & { id?: string })[] = [];
          if (edit) {
            const refs = Array.isArray(args.images) ? args.images.filter((x): x is string => typeof x === 'string').slice(0, 16) : [];
            if (!refs.length) return { text: 'Gib in "images" an, welche Bilder bearbeitet werden (Dateinamen aus dem Chat oder vault:Vault/Pfad).', isError: true };
            for (const ref of refs) {
              if (ref.startsWith('vault:')) {
                if (!deps.vaultImage) return { text: 'Bilder aus Vaults sind hier nicht erreichbar.', isError: true };
                try {
                  inputs.push(await deps.vaultImage(rc.user, ref.slice(6), ctx.options.scope));
                } catch (e) {
                  return { text: `Bild „${ref}“: ${(e as Error).message}`, isError: true };
                }
              } else {
                const f = deps.chatImage(rc.user, rc.chatId, ref);
                if (!f) return { text: `Im Chat gibt es kein Bild „${ref}“.`, isError: true };
                inputs.push(f);
              }
            }
          }
          const params = {
            ...(str(args.aspect, 10) ? { aspect: str(args.aspect, 10) } : {}),
            ...(str(args.size, 20) ? { size: str(args.size, 20) } : {}),
            ...(typeof args.n === 'number' ? { n: Math.round(args.n) } : {}),
            ...(str(args.negative, 2000) ? { negative: str(args.negative, 2000) } : {}),
          };
          const gen = deps.images.generate(rc.user, model, { prompt, params, inputs, chatId: rc.chatId, messageId: rc.messageId, sourceId: inputs[0]?.id ?? null }, rc.signal);
          let step = await gen.next();
          while (!step.done) {
            const ev = step.value;
            if (ev.type === 'progress') yield { type: 'status', phase: 'image', ...(ev.progress !== undefined ? { progress: ev.progress } : {}) };
            step = await gen.next();
          }
          const r = step.value;
          const shown = r.images.map((i) => `${i.name} (${i.width}×${i.height})`).join(', ');
          const images = deps.settings().visionFeedback ? (await Promise.all(r.images.map(async (i) => preview(deps.images.input(rc.user.id, i.id).data)))).filter((x): x is { mime: string; base64: string } => !!x) : [];
          return {
            text: `Bild${r.images.length > 1 ? 'er' : ''} erzeugt mit ${String(model.display_name || model.model_id)}: ${shown}. ${r.images.length > 1 ? 'Sie werden' : 'Es wird'} dem Nutzer unter der Antwort gezeigt; beschreibe ${r.images.length > 1 ? 'sie' : 'es'} nur kurz.${r.revisedPrompt ? ` Überarbeiteter Prompt: ${r.revisedPrompt}` : ''}${r.text ? `\n\n${r.text}` : ''}`,
            summary: `${r.images.length} Bild${r.images.length > 1 ? 'er' : ''} · ${String(model.display_name || model.model_id)}`,
            attached: r.images.map((i) => ({ id: i.id, name: i.name, mime: i.mime, size: i.size, kind: 'image' as const })),
            ...(images.length ? { images } : {}),
          };
        };
      const common = {
        source: 'images',
        sourceName: 'Bilder',
        approval: s.toolApproval,
        mode: 'tool' as const,
        timeoutMs: (s.timeoutSec + 10) * 1000,
      };
      const modelProp = (edit: boolean) => {
        const std = models.find((m) => fits(m, edit)) ?? def;
        return names.length > 1 ? { model: { type: 'string', enum: names, description: `Bildmodell (Standard: ${String(std.display_name || std.model_id)}).` } } : {};
      };
      const tools: ToolEntry[] = [
        {
          ...common,
          name: 'image_generate',
          tool: 'image_generate',
          description: 'Erzeugt ein Bild aus einer Beschreibung. Das Bild wird dem Nutzer unter der Antwort gezeigt.',
          parameters: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Genaue Bildbeschreibung: Motiv, Stil, Licht, Perspektive, Farben. Am besten auf Englisch.' },
              aspect: { type: 'string', enum: aspects, description: 'Seitenverhältnis.' },
              n: { type: 'integer', minimum: 1, maximum: Math.min(s.maxPerRequest, defCaps.maxN), description: 'Anzahl der Bilder (Standard 1).' },
              ...(defCaps.negative ? { negative: { type: 'string', description: 'Was nicht im Bild sein soll.' } } : {}),
              ...modelProp(false),
            },
            required: ['prompt'],
          },
          run: run(false),
        },
      ];
      if (models.some((m) => deps.images.caps(m).edit)) {
        tools.push({
          ...common,
          name: 'image_edit',
          tool: 'image_edit',
          description: 'Bearbeitet Bilder nach einer Anweisung (z. B. „mach den Himmel blau“) oder nimmt sie als Vorlage. Das Ergebnis ist ein neues Bild.',
          parameters: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'Was am Bild geändert oder daraus gemacht werden soll.' },
              images: { type: 'array', items: { type: 'string' }, description: 'Dateinamen von Bildern aus diesem Chat (z. B. "fuchs-1.png") oder "vault:Vaultname/Pfad/bild.png".' },
              aspect: { type: 'string', enum: aspects, description: 'Seitenverhältnis des Ergebnisses.' },
              ...modelProp(true),
            },
            required: ['prompt', 'images'],
          },
          run: run(true),
        });
      }
      return {
        tools,
        hint: `Du kannst mit image_generate Bilder erzeugen${tools.length > 1 ? ' und mit image_edit vorhandene Bilder bearbeiten' : ''}. Tu das nur, wenn der Nutzer ein Bild möchte. Schreib einen genauen Prompt; die Bilder sieht der Nutzer unter deiner Antwort – beschreibe sie danach nur kurz und erfinde keine Details.`,
      };
    },
  };
}
