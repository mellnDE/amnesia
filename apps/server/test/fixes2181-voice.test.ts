import { describe, expect, it } from 'vitest';
import { AI_SERVER_DEFAULTS, AI_VOICE_DEFAULTS, aiServerSettingsPatchSchema, aiVoiceSettingsSchema, calmText, describeProsody, migrateVoiceSettings, prosodyLabel, speakableText, splitToneTag, USER_SETTINGS_DEFAULTS, type AiMessageDTO, type AiPendingApproval, type LiveProsody } from '@vault/shared';
import { BUILTIN_SPEAKER } from '../src/services/ai/live/builtin.js';
import { ToneFilter } from '../src/services/ai/live/chunker.js';
import { CALM_INSTRUCTIONS, toneInstructions } from '../src/services/ai/live/engines.js';
import { FILLERS } from '../src/services/ai/live/fillers.js';
import * as liveService from '../src/services/ai/live/live-service.js';
import { approvalQuestion, clampTone, isApprovalYes, LIVE_TONE_PALETTE, LIVE_TONE_RULE, LIVE_VOICE_PROMPT, liveQuestionNotes, needsCard } from '../src/services/ai/live/voice-prompt.js';
import { buildRequest, type PromptSource } from '../src/services/ai/prompt-builder.js';
import { SpeechError, speechErrorText } from '../src/services/ai/live/speech.js';

/* 2.18.1: the live voice calm ("ruhig mit leichter Färbung") – findings V-1…V-11, L-48, L-49, L-56. */

const prosody = (p: Partial<LiveProsody> = {}): LiveProsody => ({ pitchHz: 140, pitchRel: 1, pitchRange: 4, loudRel: 1, rate: 4, rateRel: 1, pauses: 0.1, jitter: 0.01, seconds: 3, learning: false, ...p });

describe('the calm palette (V-2, V-5, V-6)', () => {
  it('clamps any tone onto the palette, intense or unknown words to "ruhig"', () => {
    expect(clampTone('warm, ruhig')).toBe('warm, ruhig');
    expect(clampTone('Freundliche, sachliche Art')).toBe('freundlich, sachlich');
    expect(clampTone('fröhlich, lebhaft')).toBe('ruhig');
    expect(clampTone('leise, vertraulich')).toBe('ruhig');
    expect(clampTone('überrascht!')).toBe('ruhig');
    expect(clampTone('aufgeregt, begeistert')).toBe('ruhig');
    expect(clampTone('entspannt und herzlich')).toBe('gelassen, warm');
    expect(clampTone('warm, freundlich, sachlich, ruhig')).toBe('warm, freundlich');
    expect(clampTone('')).toBe('ruhig');
    expect(clampTone(null)).toBe('ruhig');
  });

  it('asks the speech model to speak calmly, at most lightly coloured', () => {
    expect(toneInstructions(undefined)).toBe(CALM_INSTRUCTIONS);
    expect(toneInstructions('ruhig')).toBe(CALM_INSTRUCTIONS);
    expect(toneInstructions('fröhlich, lebhaft')).toBe(CALM_INSTRUCTIONS);
    expect(toneInstructions('gelassen')).toBe(CALM_INSTRUCTIONS);
    expect(toneInstructions('warm')).toBe('Sprich ruhig und gelassen, leicht warm, natürlich wie im Gespräch.');
    expect(toneInstructions('sachlich, freundlich.')).toBe('Sprich ruhig und gelassen, leicht sachlich und freundlich, natürlich wie im Gespräch.');
  });

  it('keeps the built-in emotional voice on its neutral speaker', () => {
    expect(BUILTIN_SPEAKER).toBe('neutral');
  });

  it('offers only the palette to the model and does not mirror the user', () => {
    for (const word of LIVE_TONE_PALETTE) expect(LIVE_TONE_RULE).toContain(word);
    expect(LIVE_TONE_RULE).toContain('Beginne jede Antwort mit einem Block <ton>');
    expect(LIVE_TONE_RULE).toContain('im Zweifel <ton>ruhig</ton>');
    expect(LIVE_TONE_RULE).not.toMatch(/fröhlich|lebhaft|leise|vertraulich|überrascht|wie der Nutzer klingt/);
    expect(LIVE_VOICE_PROMPT).toContain('Übernimm seine Aufregung oder Begeisterung nie');
    expect(LIVE_VOICE_PROMPT).toContain('ohne Überschwang: keine Ausrufe');
    // No performed fillers (V-9): only as what not to say.
    expect(LIVE_VOICE_PROMPT).not.toMatch(/„gute Frage“\./);
    expect(Object.values(FILLERS).flat().join(' ')).not.toMatch(/gute frage/i);
  });
});

describe('the voice of the user (V-4)', () => {
  it('says nothing when the voice sounds as usual, and neutral words otherwise', () => {
    expect(describeProsody(prosody())).toBeNull();
    // An ordinary lively sentence (8 semitones) is no news any more.
    expect(describeProsody(prosody({ pitchRange: 8 }))).toBeNull();
    expect(describeProsody(prosody({ pitchRange: 12 }))).toMatchObject({ text: 'mit starker Betonung', label: 'lebhaft' });
    const fast = describeProsody(prosody({ pitchRel: 1.3, rateRel: 1.4, loudRel: 1.6 }))!;
    expect(fast.text).toBe('spricht deutlich schneller, deutlich höher und lauter als sonst');
    expect(fast.text).not.toMatch(/aufgeregt|begeistert|angespannt|gut gelaunt|zu Beginn/);
    expect(describeProsody(prosody({ rateRel: 0.8, loudRel: 0.6 }))!.text).toBe('spricht langsamer und leiser als sonst');
    // The status line still says "ruhig" (the model gets nothing).
    expect(prosodyLabel(prosody())).toBe('ruhig');
    expect(prosodyLabel(prosody({ pitchRel: 1.3, rateRel: 1.4, loudRel: 1.6 }))).toBe('lebhaft');
    expect(prosodyLabel(prosody({ seconds: 0.3 }))).toBeNull();
  });

  it('goes with the newest spoken question only', () => {
    const live = { tone: 'spricht schneller als sonst' };
    expect(liveQuestionNotes(live).join('\n')).toContain('<stimme');
    expect(liveQuestionNotes(live, false).join('\n')).not.toContain('<stimme');
    expect(liveQuestionNotes({ ...live, seen: 'Ein Tisch' }, false).join('\n')).toContain('<kamerabild');
  });
});

describe('spoken text (V-8) and the tone tag (L-56)', () => {
  it('speaks an exclamation mark as a full stop, "?!" as a question', () => {
    expect(speakableText('Hallo! Das ist ja toll!!')).toBe('Hallo. Das ist ja toll.');
    expect(speakableText('Wirklich?! Echt!?')).toBe('Wirklich? Echt?');
    expect(speakableText('Sieh mal: ![Bild](x.png) da')).toBe('Sieh mal: da');
  });

  it('drops an unfinished <ton> at the end of the answer', () => {
    const open = new ToneFilter();
    expect(open.push('<ton>warm, ru')).toBe('');
    expect(open.flush()).toBe('');
    const prefix = new ToneFilter();
    expect(prefix.push('<to')).toBe('');
    expect(prefix.flush()).toBe('');
    // The model forgot to close it before whole sentences: those are spoken.
    const forgot = new ToneFilter();
    expect(forgot.push('<ton>ruhig Klar, das mach ich.')).toBe('');
    expect(forgot.flush()).toBe('Klar, das mach ich.');
    // … never the tone itself, also with several tone words or after a tool call (review A′).
    const two = new ToneFilter();
    expect(two.push('<TON>warm, ruhig. Gern, ')).toBe('');
    expect(two.push('das geht.')).toBe('');
    expect(two.flush()).toBe('Gern, das geht.');
    const afterTool = new ToneFilter();
    expect(afterTool.push('Erledigt. ')).toBe('Erledigt. ');
    expect(afterTool.push('<ton>ruhig Die Notiz ist da.')).toBe('');
    expect(afterTool.flush()).toBe('Die Notiz ist da.');
    // Held back over 200 characters without the end tag: still spoken, without the tone.
    const long = new ToneFilter();
    const sentence = 'Das ist ein langer Satz über das Wetter in Köln. ';
    let said = long.push(`<ton>sachlich ${sentence.repeat(5)}`);
    said += long.flush();
    expect(said.trim()).toBe(sentence.repeat(5).trim());
    // A later unfinished one (after a tool call) is dropped too.
    const later = new ToneFilter();
    expect(later.push('Erledigt. <ton>ruh')).toBe('Erledigt. ');
    expect(later.flush()).toBe('');
    // Nothing held back: nothing to flush.
    const plain = new ToneFilter();
    expect(plain.push('Hallo.')).toBe('Hallo.');
    expect(plain.flush()).toBe('');
  });

  it('splits tone tags robustly: attributes, a stray end tag, an unfinished tag at the end', () => {
    expect(splitToneTag('<TON stil="x">warm</TON > Klar.')).toEqual({ text: 'Klar.', tone: 'warm' });
    expect(splitToneTag('Klar.</ton> Gern.')).toEqual({ text: 'Klar. Gern.', tone: null });
    expect(splitToneTag('Klar, gern. <ton>ruhig')).toEqual({ text: 'Klar, gern. ', tone: null });
    expect(splitToneTag('Ohne Ton.')).toEqual({ text: 'Ohne Ton.', tone: null });
    // Never closed before whole sentences (review A′): the tone words are the tone, not part of the answer.
    expect(splitToneTag('<ton>ruhig Klar, das mach ich gleich.')).toEqual({ text: 'Klar, das mach ich gleich.', tone: 'ruhig' });
    expect(speakableText('<ton>warm, freundlich Ja, gern!')).toBe('Ja, gern.');
    expect(speakableText('<ton>warm</ton> Hallo.')).toBe('Hallo.');
  });
});

describe('one tone setting (L-48) and no bridge (L-49)', () => {
  it('takes old settings over: ttsStyle false or toneMode off become neutral, else calm', () => {
    expect(migrateVoiceSettings({ ttsStyle: false, toneMode: 'conversation', speed: 1.1 })).toEqual({ tone: 'neutral', speed: 1.1 });
    expect(migrateVoiceSettings({ ttsStyle: true, toneMode: 'off' })).toEqual({ tone: 'neutral' });
    expect(migrateVoiceSettings({ ttsStyle: true, toneMode: 'answer' })).toEqual({ tone: 'calm' });
    expect(migrateVoiceSettings({ toneMode: 'conversation' })).toEqual({ tone: 'calm' });
    expect(migrateVoiceSettings({ tone: 'neutral', bridge: true })).toEqual({ tone: 'neutral' });
    expect(migrateVoiceSettings({ speed: 1 })).toEqual({ speed: 1 });
    expect(migrateVoiceSettings(null)).toEqual({});
    // Stored settings over the defaults, as the server reads them.
    const stored = aiVoiceSettingsSchema.parse({ ...AI_VOICE_DEFAULTS, ...migrateVoiceSettings({ ttsStyle: false, bridge: true }) });
    expect(stored.tone).toBe('neutral');
    expect('bridge' in stored || 'ttsStyle' in stored || 'toneMode' in stored).toBe(false);
  });

  it('takes old field names in a change of the admin settings', () => {
    expect(aiServerSettingsPatchSchema.parse({ voice: { ttsStyle: false } }).voice).toEqual({ tone: 'neutral' });
    expect(aiServerSettingsPatchSchema.parse({ voice: { tone: 'calm', speed: 1 } }).voice).toEqual({ tone: 'calm', speed: 1 });
    expect(aiServerSettingsPatchSchema.parse({}).voice).toBeUndefined();
    // Not an object: refused as before, not taken as an empty change.
    expect(() => aiServerSettingsPatchSchema.parse({ voice: 'calm' })).toThrow();
    expect(() => aiServerSettingsPatchSchema.parse({ voice: null })).toThrow();
    // Only the speed: the tone stays as it is (nothing else in the change).
    expect(aiServerSettingsPatchSchema.parse({ voice: { speed: 1.2 } }).voice).toEqual({ speed: 1.2 });
    expect(() => aiServerSettingsPatchSchema.parse({ voice: { tone: 'fröhlich' } })).toThrow();
  });

  it('is calm by default and has no bridge any more', () => {
    expect(AI_VOICE_DEFAULTS.tone).toBe('calm');
    expect(Object.keys(AI_VOICE_DEFAULTS)).not.toEqual(expect.arrayContaining(['bridge']));
    expect(Object.keys(liveService)).not.toEqual(expect.arrayContaining(['BRIDGE_PROMPT']));
    expect(Object.keys(liveService)).not.toEqual(expect.arrayContaining(['bridgeLine']));
  });
});

/* Round 2 (2.18.1): R-1, R-3, R-4, R-5, R-13, R-15. */

describe('a spoken OK for a tool (R-13, R-15)', () => {
  it('takes only a short, clear yes – no question, nothing hesitant or conditional', () => {
    for (const yes of ['Ja.', 'Ja bitte.', 'Ja, mach.', 'Ja, mach das.', 'Okay.', 'Genau.', 'Ja, gerne!', 'Yeah.', 'Mach das.', 'Jo, leg los.']) expect(isApprovalYes(yes), yes).toBe(true);
    for (const no of ['Bitte?', 'Ja?', 'Okay, warte mal.', 'Ja, aber nur die erste.', 'Moment.', 'Ja, nein, lieber nicht.', 'Okay, ich lösche die Notiz.', 'Ja, mach mal langsam.', 'Bitte.', 'Ja, ich will das wirklich ganz sicher so haben.', '']) expect(isApprovalYes(no), no).toBe(false);
  });

  it('wants the card for deleting, moving, renaming, overwriting and code; creating may be said', () => {
    const base: AiPendingApproval = { id: 'x', source: 'vault', sourceName: 'Notizen', tool: 'note_write', description: '', args: '{}' };
    const change = (kind: 'move' | 'copy' | 'transfer' | 'delete' | 'rename') => ({ ...base, change: { kind, vault: 'V', items: ['a'] } });
    for (const p of [change('delete'), change('move'), change('transfer'), change('rename'), { ...base, note: { vault: 'V', path: 'a.md', mode: 'replace' as const } }, { ...base, code: { language: 'python', code: 'print(1)' } as any }, { ...base, run: true }]) expect(needsCard(p)).toBe(true);
    for (const p of [change('copy'), { ...base, newVault: 'Neu' }, { ...base, note: { vault: 'V', path: 'a.md', mode: 'create' as const } }, { ...base, note: { vault: 'V', path: 'a.md', mode: 'append' as const } }]) expect(needsCard(p)).toBe(false);
    expect(approvalQuestion(change('delete'))).toBe('Darf ich einen Eintrag in „V“ löschen? Bitte bestätige das auf der Karte.');
    expect(approvalQuestion({ ...base, newVault: 'Neu' })).toBe('Darf ich den Vault „Neu“ anlegen? Sag einfach ja oder nein.');
  });

  it('never takes the AI\'s own words as the answer', () => {
    const question = 'Darf ich den Vault „Ja gerne“ anlegen? Sag einfach ja oder nein.';
    // Several words: compared with everything it said.
    expect(liveService.echoed('Okay, ich lösche die Notiz.', 'Okay, ich lösche die Notiz Einkauf.', 'Darf ich die Notiz löschen?')).toBe(true);
    // One or two: with the question only (a short "Ja" into the question is the user's) …
    expect(liveService.echoed('Ja.', 'Ja, das mache ich.', 'Darf ich den Vault „Urlaub“ anlegen? Sag einfach ja oder nein.')).toBe(false);
    expect(liveService.echoed('Ja, gerne.', 'Ja, gerne.', 'Darf ich den Vault „Urlaub“ anlegen?')).toBe(false);
    // … unless the question itself says it.
    expect(liveService.echoed('Ja, gerne.', '', question)).toBe(true);
  });
});

describe('a calm voice (R-1, R-3, R-4, R-5)', () => {
  it('reads no emojis and no excited interjections at the start of a sentence', () => {
    expect(speakableText('Wow, das ist toll! 😀 Haha, ja. Oh, schade.')).toBe('Das ist toll. Ja. Schade.');
    expect(speakableText('Juhu! Wir sind da 🇩🇪.')).toBe('Wir sind da.');
    expect(speakableText('Daumen 👍🏽 hoch, Familie 👨‍👩‍👧 da, 1️⃣ Punkt.')).toBe('Daumen hoch, Familie da, 1 Punkt.');
    // Words that only start like one stay.
    expect(speakableText('Ohne Zucker. Ohren auf.')).toBe('Ohne Zucker. Ohren auf.');
  });

  it('makes earlier answers calmer for the history, markdown kept', () => {
    expect(calmText('Super! **Fett** und ![Bild](x.png) 🎉 Echt?!')).toBe('Super. **Fett** und ![Bild](x.png) Echt?');
  });

  it('has no think filler that sounds like agreement, and the prompt allows only "hm" and "also"', () => {
    expect(FILLERS.think).not.toEqual(expect.arrayContaining(['Okay.']));
    expect(FILLERS.think.join(' ')).not.toMatch(/okay/i);
    expect(LIVE_VOICE_PROMPT).toContain('„hm“, „also“.');
    expect(LIVE_VOICE_PROMPT).not.toMatch(/„ach so“|„okay“/);
  });

  const message = (id: string, parentId: string | null, role: 'user' | 'assistant', content: string, extra: AiMessageDTO['extra'] = {}): AiMessageDTO => ({ id, parentId, role, content, reasoning: '', reasoningMs: null, extra, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '' });
  const source = (messages: AiMessageDTO[], tone: 'calm' | 'neutral' = 'calm'): PromptSource => ({
    settings: { ...AI_SERVER_DEFAULTS, voice: { ...AI_SERVER_DEFAULTS.voice, tone } },
    user: { id: 'u', username: 'u', displayName: 'U' } as any,
    prefs: USER_SETTINGS_DEFAULTS as any,
    chatId: 'c',
    chat: { params_json: '{}', system_prompt: '' },
    model: { params_json: '{}', system_prompt: '', model_id: 'm', thinking: 0, vision: 0 },
    answer: message('a2', messages.at(-1)!.id, 'assistant', ''),
    messages,
    memories: [],
    contextProviders: [],
    contextLength: null,
    keepAlive: () => undefined,
    file: () => undefined,
    imageBase64: () => '',
    codeUsable: () => false,
  });

  it('asks for a tone only when the voice follows one (R-1)', async () => {
    const asked = (voiceStyle?: boolean, tone: 'calm' | 'neutral' = 'calm') => buildRequest(source([message('q1', null, 'user', 'Wie geht es dir?', { live: voiceStyle === undefined ? {} : { voiceStyle } })], tone));
    expect((await asked(true)).system).toContain(LIVE_TONE_RULE);
    // Piper, a speech model without instructions, or the built-in voice after a fallback: no rule.
    expect((await asked(false)).system).not.toContain(LIVE_TONE_RULE);
    expect((await asked(undefined)).system).not.toContain(LIVE_TONE_RULE);
    expect((await asked(true, 'neutral')).system).not.toContain(LIVE_TONE_RULE);
    expect((await asked(false)).system).toContain(LIVE_VOICE_PROMPT);
  });

  it('gives earlier answers back calmer in a spoken conversation, as they were in a typed one (R-3)', async () => {
    const history = [message('q0', null, 'user', 'Hallo!'), message('a0', 'q0', 'assistant', 'Hallo! Schön, dich zu hören 😊 Wirklich?!')];
    const spoken = await buildRequest(source([...history, message('q1', 'a0', 'user', 'Und jetzt?', { live: {} })]));
    expect(spoken.messages[1]).toMatchObject({ role: 'assistant', text: 'Hallo. Schön, dich zu hören Wirklich?' });
    // The user's words stay as they were.
    expect(spoken.messages[0].text).toBe('Hallo!');
    const typed = await buildRequest(source([...history, message('q1', 'a0', 'user', 'Und jetzt?')]));
    expect(typed.messages[1].text).toBe('Hallo! Schön, dich zu hören 😊 Wirklich?!');
  });
});

/* Review M1′ (2.18.1): echo of the question's hint, destructive MCP tools, code in the calmer history, error texts. */

describe('review M1′ of the live mode', () => {
  it('takes a lone "Ja" for the echo of "Sag einfach ja oder nein" only while that hint played', () => {
    const question = 'Darf ich den Vault „Urlaub“ anlegen? Sag einfach ja oder nein.';
    expect(liveService.echoed('Ja.', '', question)).toBe(false);
    expect(liveService.echoed('Ja.', '', question, true)).toBe(true);
    expect(liveService.echoed('Ja oder nein.', '', question, true)).toBe(true);
    expect(liveService.echoed('Ja, mach das.', '', question, true)).toBe(false);
  });

  it('takes a "Ja" begun in the last moments of the hint for the user\'s once speech went on after the voice (2.18.1)', () => {
    // The question of the e2e (3350 ms at 24 kHz, fully sent); 16 kHz utterance audio: 32 bytes per ms.
    const question = 'Darf ich den Vault „E2E Einkauf“ anlegen? Sag einfach ja oder nein.';
    const a = { seq: 0, question, piece: { ms: 3350 }, sent: 3350 * 48 };
    const bytes = (ms: number) => ms * 32;
    // Cut 1058 ms after the end, 1440 ms of the utterance by then (320 ms from before the speech): begun at 3288 ms.
    const late = { seq: 0, ms: 4408, bytes: bytes(1440) };
    expect(liveService.duringHint(a, late)).toBe(true);
    // Echo only: nothing voiced once the voice had died away (or less than two frames) – still a possible echo.
    expect(liveService.duringHint(a, late, 32)).toBe(true);
    // Said on after the voice ended: the user's.
    expect(liveService.duringHint(a, late, 64)).toBe(false);
    expect(liveService.duringHint(a, late, 3500)).toBe(false);
    // Before the hint (into "Darf ich …") or well after the voice: the user's anyway; the answer to another piece: no hint.
    expect(liveService.duringHint(a, { seq: 0, ms: 1200, bytes: bytes(900) })).toBe(false);
    expect(liveService.duringHint(a, { seq: 0, ms: 5000, bytes: bytes(900) })).toBe(false);
    expect(liveService.duringHint(a, { seq: 1, ms: 3000, bytes: bytes(900) })).toBe(false);
    // Unknown where it began: not taken for the hint's echo (and no OK anyway, questionHeard).
    expect(liveService.duringHint(a, null, 0)).toBe(false);
  });

  it('wants the card for an MCP tool its server marks as destructive', () => {
    const mcp: AiPendingApproval = { id: 'x', source: 'mcp:s', sourceName: 'Tracker', tool: 'delete_issue', description: '', args: '{}' };
    expect(needsCard(mcp)).toBe(false);
    expect(needsCard({ ...mcp, destructive: true })).toBe(true);
    expect(approvalQuestion({ ...mcp, destructive: true })).toBe('Darf ich das Werkzeug „delete_issue“ von Tracker benutzen? Bitte bestätige das auf der Karte.');
  });

  it('leaves code and addresses in the calmer history as they were', () => {
    expect(calmText('Toll! `a != b` und\n```sh\n#!/bin/sh\necho hi!\n```\nSiehe https://x.org/#!/a Ende!!')).toBe('Toll. `a != b` und\n```sh\n#!/bin/sh\necho hi!\n```\nSiehe https://x.org/#!/a Ende.');
  });

  it('shows users no credentials, addresses with keys or file paths of a failed speech or model call (X-9)', () => {
    const leaky = new Error('connect failed: https://user:geheim@tts.lan/v1/audio?key=abc123 Bearer sk-abcdefghijkl /opt/app/node_modules/sherpa/lib.node');
    const text = liveService.errorText(leaky);
    for (const secret of ['geheim', 'abc123', 'sk-abcdefghijkl', '/opt/app']) expect(text).not.toContain(secret);
    expect(speechErrorText(leaky)).not.toContain('geheim');
    // Admins (speech test) see the speech server's words; users the status only.
    const e = new SpeechError('Sprachausgabe: 500', 500, 'CUDA out of memory at /srv/model');
    expect(speechErrorText(e)).toBe('Sprachausgabe: 500');
    expect(speechErrorText(e, true)).toBe('Sprachausgabe: 500 – CUDA out of memory at /srv/model');
  });
});
