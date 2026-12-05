import { VOICE_MODELS, type VoiceEngine } from '@vault/shared';
import type { BuiltinVoice } from './builtin.js';
import { speaksWithStyle, synthesize, transcribe, type SpeechEndpoint } from './speech.js';
import { clampTone } from './voice-prompt.js';

/**
 * Where the live mode's speech runs (2.18.0-beta.2): built into the server (sherpa-onnx) or on an OpenAI-compatible
 * speech server (speaches, Qwen3-TTS on vLLM-Omni, OpenAI …). The session talks to both the same way.
 */
export interface SttEngine {
  kind: VoiceEngine;
  /** Where it runs, for people: "Parakeet TDT 0.6B v3" or "http://voice:8000/v1 · whisper-1". */
  label: string;
  /** Text of PCM16 mono audio ('' = nothing understood). */
  transcribe(pcm: Buffer, opts: { language: string; prompt?: string; rate?: number; signal?: AbortSignal }): Promise<string>;
}

export interface TtsEngine {
  kind: VoiceEngine;
  /** Which engine speaks (server address and model): spoken clips are kept per engine and voice. */
  id: string;
  /** Where it runs, for people: "Piper" or "http://voice-tts:8091/v1 · Qwen/Qwen3-TTS-…". */
  label: string;
  /** Voices offered to users (the first is the default; empty = the model's only voice). */
  voices: string[];
  /**
   * Follows the tone the model chose (`instructions`, clamped onto the calm palette): only then the model is asked for
   * `<ton>` (2.18.1, R-1). False for Piper and for speech models without instructions.
   */
  style: boolean;
  /** PCM16 mono at LIVE_OUT_RATE, in pieces. */
  synthesize(text: string, opts: { voice: string; speed: number; tone?: string; language?: string; signal?: AbortSignal; idleMs?: number }): AsyncGenerator<Buffer>;
}

export function remoteStt(ep: SpeechEndpoint, model: string): SttEngine {
  return { kind: 'server', label: `${ep.baseUrl} · ${model}`, transcribe: (pcm, opts) => transcribe(ep, pcm, { model, ...opts }) };
}

/**
 * A speech server. A model that follows instructions always gets the calm one; with `style` (voice.tone `calm`) also
 * the tone of the answer, clamped onto the calm palette (2.18.1, L-48, V-6).
 */
export function remoteTts(ep: SpeechEndpoint, model: string, voices: string[], style: boolean): TtsEngine {
  const instructed = speaksWithStyle(model);
  return {
    kind: 'server',
    id: `server ${ep.baseUrl} ${model}`,
    label: `${ep.baseUrl} · ${model}`,
    voices,
    style: style && instructed,
    synthesize: (text, { tone, ...opts }) => synthesize(ep, text, { model, ...opts, ...(instructed ? { instructions: toneInstructions(style ? tone : null) } : {}) }),
  };
}

export function builtinStt(voice: BuiltinVoice, modelId: string): SttEngine {
  return { kind: 'builtin', label: VOICE_MODELS.find((m) => m.id === modelId)?.name ?? modelId, transcribe: (pcm, opts) => voice.transcribe(modelId, pcm, opts.rate, opts.signal) };
}

/** The built-in voice (Piper): always its neutral speaker, so it follows no tone (2.18.1, R-1). */
export function builtinTts(voice: BuiltinVoice): TtsEngine {
  return {
    kind: 'builtin',
    id: 'builtin',
    label: 'Piper',
    voices: voice.voices(),
    style: false,
    synthesize: (text, opts) => voice.synthesize(opts.voice, text, { speed: opts.speed, signal: opts.signal }),
  };
}

/** The calm instruction: without a tone, and the base of every other (measured best, see toneInstructions). */
export const CALM_INSTRUCTIONS = 'Sprich ruhig und natürlich wie im Gespräch.';

/**
 * The tone the model chose, as instructions for a speech model that follows them: always calm, at most lightly
 * coloured by the clamped tone (2.18.1, V-6); without a colour the calm one (beta.5, L-28: with German instructions
 * the Qwen voices were understood best and changed their pitch least – WER 12.1 % against 14.2 % without and 14.1 %
 * with English instructions, 9 voices × 20 sentences).
 */
export function toneInstructions(tone?: string | null): string {
  const colour = tone ? clampTone(tone).split(', ').filter((w) => w !== 'ruhig' && w !== 'gelassen') : [];
  return colour.length ? `Sprich ruhig und gelassen, leicht ${colour.join(' und ')}, natürlich wie im Gespräch.` : CALM_INSTRUCTIONS;
}
