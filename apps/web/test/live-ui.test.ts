import { afterEach, describe, expect, it } from 'vitest';
import { hasTranslation } from '@vault/shared';
import { clearLiveUiNotes, noteLiveUiChange, takeLiveUiNote } from '../src/screens/ai/live/live-ui-note';
import { toggleDetails, toggleLivePanel, useLive, type LivePhase } from '../src/screens/ai/live/live-client';
import { liveEscape, routeLabel, ROUTER_LIMIT_MS } from '../src/screens/ai/live/live-ui';

afterEach(() => {
  clearLiveUiNotes();
  useLive.setState({ open: false, phase: 'listen', details: false, panel: null, muted: false, note: null });
});

describe('live overlay: Escape (L-52)', () => {
  const closed = { details: false, panel: null, approval: null };

  it('ends the conversation only when nothing is open', () => {
    expect(liveEscape(closed)).toBe('end');
  });

  it('closes the details first', () => {
    expect(liveEscape({ ...closed, details: true })).toBe('close-details');
    expect(liveEscape({ ...closed, details: true, approval: { id: 'a' } })).toBe('close-details');
  });

  it('closes the settings sheet', () => {
    expect(liveEscape({ ...closed, panel: 'settings' })).toBe('close-panel');
  });

  it('never ends the call while a tool waits for approval', () => {
    expect(liveEscape({ ...closed, approval: { id: 'a' } })).toBe('ignore');
  });
});

describe('live details: router label (L-57)', () => {
  it('names the decision', () => {
    expect(routeLabel({ decision: 'simple', ms: 300 })).toBe('Schnelles Modell');
    expect(routeLabel({ decision: 'tool', ms: 300 })).toBe('Ausführliches Modell (Auftrag)');
    expect(routeLabel({ decision: 'hard', ms: 300 })).toBe('Ausführliches Modell');
  });

  it('tells a late router from a broken one', () => {
    expect(routeLabel({ decision: 'hard', ms: ROUTER_LIMIT_MS + 5, fallback: true })).toBe('Schnelles Modell zu spät');
    expect(routeLabel({ decision: 'hard', ms: ROUTER_LIMIT_MS, fallback: true })).toBe('Schnelles Modell zu spät');
    expect(routeLabel({ decision: 'hard', ms: 40, fallback: true })).toBe('Schnelles Modell ausgefallen');
  });

  it('has an English text for every label', () => {
    const labels = [
      routeLabel({ decision: 'simple', ms: 0 }),
      routeLabel({ decision: 'tool', ms: 0 }),
      routeLabel({ decision: 'hard', ms: 0 }),
      routeLabel({ decision: 'hard', ms: ROUTER_LIMIT_MS, fallback: true }),
      routeLabel({ decision: 'hard', ms: 0, fallback: true }),
    ];
    expect(labels.filter((l) => !hasTranslation(l))).toEqual([]);
  });
});

describe('live overlay: R7-L06 error phase & R7-L07 UI note lifecycle', () => {
  it('supports dedicated error phase label with English translation', () => {
    const err: LivePhase = 'error';
    useLive.setState({ open: true, phase: err });
    expect(useLive.getState().phase).toBe('error');
    expect(hasTranslation('Fehler')).toBe(true);
  });

  it('keeps UI change notes across sheet toggles until sent or explicitly cleared on call end', () => {
    noteLiveUiChange('voice', 'Stimme', { voice: 'Nova' });
    toggleLivePanel('settings');
    expect(useLive.getState().panel).toBe('settings');
    toggleLivePanel('settings');
    expect(useLive.getState().panel).toBeNull();
    toggleDetails(true);
    expect(useLive.getState().details).toBe(true);

    // Note is still pending even after settings/details toggles.
    expect(takeLiveUiNote()).toContain('Stimme');
    expect(takeLiveUiNote()).toBeUndefined();

    // Explicit clear resets pending notes cleanly (used by Session.close()).
    noteLiveUiChange('pause', 'Pause', { pause: 'short' });
    clearLiveUiNotes();
    expect(takeLiveUiNote()).toBeUndefined();
  });
});
