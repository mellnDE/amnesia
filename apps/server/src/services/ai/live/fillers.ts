/**
 * Short sounds of a conversation: a filler while the model thinks ("Hm …"), one while a tool runs ("Moment, ich
 * schau kurz nach."), and a quiet backchannel ("Mhm.") in a pause of a long utterance. Spoken once per voice and
 * kept in memory, so they play at once.
 */
export type FillerKind = 'think' | 'tool' | 'backchannel' | 'deep';

export const FILLERS: Record<FillerKind, string[]> = {
  /** No "Okay." (2.18.1, R-4): it sounded like agreement to what the user just said. */
  think: ['Hm.', 'Hm, Moment.', 'Also.', 'Moment.'],
  tool: ['Moment, ich schau kurz nach.', 'Einen Augenblick.', 'Warte, ich such das mal raus.', 'Ich guck mal eben.'],
  backchannel: ['Mhm.', 'Ja.', 'Hm.', 'Okay.'],
  /** The router handed a hard question to the bigger model (beta.3): it may take a moment. No praise of the question (V-9). */
  deep: ['Moment, da denk ich kurz nach.', 'Lass mich kurz überlegen.', 'Hm, das muss ich mir kurz überlegen.'],
};

/** Spoken fillers per voice (LRU, small). */
export class FillerCache {
  private map = new Map<string, Buffer>();
  constructor(private readonly max = 64) {}
  get(voice: string, text: string): Buffer | undefined {
    const k = `${voice}\u0000${text}`;
    const v = this.map.get(k);
    if (v) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(voice: string, text: string, pcm: Buffer) {
    const k = `${voice}\u0000${text}`;
    this.map.delete(k);
    this.map.set(k, pcm);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}
