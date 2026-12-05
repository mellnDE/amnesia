import { describe, expect, it } from 'vitest';
import { asksToRemember, isQuestionEcho, speaksAboutSelf } from '../src/services/ai/memory-rules.js';

describe('memory rules (2.13.1)', () => {
  it('learns on its own only from messages about the user', () => {
    for (const q of ['Was ist ein Quasar?', 'Erklär mir Rekursion', 'Übersetz mir das bitte ins Englische', 'Kannst du mir sagen, wie spät es ist?', 'Tell me about black holes', 'Can you help me with this regex?', 'Was ist im Garten los?', 'Wie funktioniert die Photosynthese?'])
      expect(speaksAboutSelf(q), q).toBe(false);
    for (const q of ['Übrigens, ich heiße Clara', 'Antworte mir bitte immer auf Englisch', 'Mein Hund heißt Bello', 'I am a teacher', 'My name is Ada', 'Erklär mir Rekursion, ich bin Anfänger', 'Wir ziehen nächstes Jahr nach Köln'])
      expect(speaksAboutSelf(q), q).toBe(true);
  });

  it('takes "remember" as a request, not as a question', () => {
    for (const q of ['Merk dir: ich heiße Bertram', 'Merke dir, dass ich Tee mag', 'Vergiss nicht, dass ich Veganer bin', 'Remember that I like tea', 'Please remember: no emojis', "Don't forget my birthday is in May"])
      expect(asksToRemember(q), q).toBe(true);
    for (const q of ['Do you remember my name?', 'How do I remember vocabulary better?', 'Was ist ein Merkzettel?'])
      expect(asksToRemember(q), q).toBe(false);
  });

  it('drops facts that only retell a question', () => {
    for (const f of ['Der Nutzer interessiert sich für Quasare.', 'Der Nutzer möchte wissen, was Rekursion ist.', 'Der Nutzer fragt nach dem Wetter.', 'The user is interested in black holes.', 'The user wants to know about X.'])
      expect(isQuestionEcho(f), f).toBe(true);
    for (const f of ['Der Nutzer heißt Clara.', 'Die Nutzerin ist Lehrerin.', 'Der Nutzer möchte Antworten auf Englisch.', 'The user lives in Berlin.'])
      expect(isQuestionEcho(f), f).toBe(false);
  });
});
