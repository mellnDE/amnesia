import { describe, expect, it } from 'vitest';
import { normalizeServerUrl } from '../src/index.js';

describe('normalizeServerUrl', () => {
  it('adds scheme and default port for bare hosts/IPs', () => {
    expect(normalizeServerUrl('192.168.1.10')).toBe('http://192.168.1.10:5141');
    expect(normalizeServerUrl(' nas.local/ ')).toBe('http://nas.local:5141');
    expect(normalizeServerUrl('nas:8080')).toBe('http://nas:8080');
  });
  it('keeps explicit schemes (reverse proxy)', () => {
    expect(normalizeServerUrl('https://notes.example.com')).toBe('https://notes.example.com');
    expect(normalizeServerUrl('http://10.0.0.2:5141/')).toBe('http://10.0.0.2:5141');
  });
  it('returns empty for empty input', () => {
    expect(normalizeServerUrl('  ')).toBe('');
  });
});
