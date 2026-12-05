import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { autoReplaceEmojiOnColon, emojiMention, EmojiMenu } from '../src/screens/ai/EmojiMenu';
import { searchEmojis } from '../../../packages/shared/src/emoji-data.js';

describe('Ask AI composer emoji menu & auto-replace', () => {
  it('detects :query at start, after whitespace, and after opening punctuation', () => {
    expect(emojiMention(':', 1)).toEqual({ from: 0, query: '' });
    expect(emojiMention('Hallo :joy', 10)).toEqual({ from: 6, query: 'joy' });
    expect(emojiMention('(:rakete', 8)).toEqual({ from: 1, query: 'rakete' });
    expect(emojiMention('Hinweis:', 8)).toBeNull();
    expect(emojiMention('Hallo : ', 8)).toBeNull();
  });

  it('suppresses :query inside inline backticks, fenced code blocks, and URLs', () => {
    expect(emojiMention('`code :joy', 10)).toBeNull();
    expect(emojiMention('`code` :joy', 11)).toEqual({ from: 7, query: 'joy' });
    expect(emojiMention('```\n:joy', 8)).toBeNull();
    expect(emojiMention('```\ncode\n```\n:joy', 17)).toEqual({ from: 13, query: 'joy' });
    expect(emojiMention('https://example.com/:joy', 24)).toBeNull();
  });

  it('auto-replaces :code: on closing colon outside code/URLs', () => {
    expect(autoReplaceEmojiOnColon('Hallo :joy', 'Hallo :joy:', 11)).toEqual({
      text: 'Hallo 😂',
      caret: 'Hallo 😂'.length,
    });
    expect(autoReplaceEmojiOnColon('Mitte :+1 und mehr', 'Mitte :+1: und mehr', 10)).toEqual({
      text: 'Mitte 👍 und mehr',
      caret: 'Mitte 👍'.length,
    });
    // Deleting after a colon must not trigger replacement
    expect(autoReplaceEmojiOnColon('Hallo :joy:x', 'Hallo :joy:', 11)).toBeNull();
    // Inside inline code or unknown code must not replace
    expect(autoReplaceEmojiOnColon('`:joy', '`:joy:', 6)).toBeNull();
    expect(autoReplaceEmojiOnColon('` :joy', '` :joy:', 7)).toBeNull();
    expect(autoReplaceEmojiOnColon('Hallo :unknown_xyz', 'Hallo :unknown_xyz:', 19)).toBeNull();
  });

  it('renders EmojiMenu with emoji glyph and highlighted shortcode', () => {
    const items = searchEmojis('joy', 3);
    const html = renderToStaticMarkup(
      createElement(EmojiMenu, {
        items,
        sel: 0,
        query: 'joy',
        onPick: () => {},
        onHover: () => {},
      }),
    );
    expect(html).toContain('id="ai-emoji-menu"');
    expect(html).toContain('ai-emoji-glyph');
    expect(html).toContain('😂');
    expect(html).toContain(':<b>joy</b>:');
  });
});
