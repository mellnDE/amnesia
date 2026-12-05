import type { AiStep, AiToolStep } from '@vault/shared';

/**
 * Steps for the Antigravity CLI's own tools (2.32, G-25): its image-generator sub-agent runs without us, so a helper's
 * step stayed empty and a picture (or a failed try) showed only in the text. Its tool calls become steps, the pictures
 * it made are named on the image step.
 */
export const NATIVE_SOURCE = 'agy';
export const IMAGE_TOOL = 'image-generator';

type NativeEvent = { id: string; name: string; title: string; state: 'running' | 'done' | 'error' };

/** The steps with the CLI tool's step added or updated (`at`: when it started, for its duration). */
export function nativeStep<T extends AiStep | AiToolStep>(steps: T[], ev: NativeEvent, started: Map<string, number>): T[] {
  const id = `agy-${ev.id}`;
  if (!started.has(id)) started.set(id, Date.now());
  const step: AiToolStep = {
    kind: 'tool',
    id,
    source: NATIVE_SOURCE,
    sourceName: 'Gemini',
    tool: ev.name,
    args: '',
    state: ev.state,
    ...(ev.state !== 'running' ? { ms: Date.now() - started.get(id)! } : {}),
    ...(ev.title ? { summary: ev.state === 'error' ? `Fehlgeschlagen: ${ev.title}`.slice(0, 160) : ev.title } : {}),
  };
  const at = steps.findIndex((s) => s.kind === 'tool' && s.id === id);
  if (at < 0) return [...steps, step as T];
  const prev = steps[at] as AiToolStep;
  // The names of the pictures stay once they are known.
  const kept = prev.summary?.startsWith('Bild erzeugt') ? { summary: prev.summary } : {};
  return steps.map((s, j) => (j === at ? ({ ...step, ...kept } as T) : s));
}

/**
 * The pictures the CLI made: named on its (last) image step; without one (an older CLI that does not report its tools)
 * a step of their own.
 */
export function pictureStep<T extends AiStep | AiToolStep>(steps: T[], names: string[], addMissing: boolean): T[] {
  if (!names.length) return steps;
  const summary = `Bild erzeugt: ${names.join(', ')}`.slice(0, 160);
  let at = -1;
  steps.forEach((s, j) => {
    if (s.kind === 'tool' && s.source === NATIVE_SOURCE && /image/i.test(s.tool) && s.state !== 'error') at = j;
  });
  if (at >= 0) return steps.map((s, j) => (j === at ? ({ ...(s as AiToolStep), state: 'done', summary } as T) : s));
  if (!addMissing) return steps;
  const step: AiToolStep = { kind: 'tool', id: `agy-bilder-${steps.length}`, source: NATIVE_SOURCE, sourceName: 'Gemini', tool: IMAGE_TOOL, args: '', state: 'done', summary };
  return [...steps, step as T];
}
