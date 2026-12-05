import { describe, expect, it } from 'vitest';
import { applyTemplate, formatDate } from '../src/lib/date-format';

describe('date formats and templates', () => {
  const d = new Date(2026, 9, 6, 9, 5, 7);
  it('formats moment-like tokens', () => {
    expect(formatDate(d, 'YYYY-MM-DD')).toBe('2026-10-06');
    expect(formatDate(d, 'D. MMMM YYYY, HH:mm:ss')).toBe('6. Oktober 2026, 09:05:07');
    expect(formatDate(d, 'dddd [KW] YY')).toBe('Dienstag KW 26');
  });
  it('fills template placeholders', () => {
    expect(applyTemplate('# {{title}}\n{{date}} {{time}} {{date:dddd}}', { title: 'Notiz', date: d, dateFormat: 'DD.MM.YYYY', timeFormat: 'HH:mm' })).toBe('# Notiz\n06.10.2026 09:05 Dienstag');
  });
});
