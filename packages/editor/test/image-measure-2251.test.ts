import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { EditorView } from '@codemirror/view';
import { remeasureContent } from '../src/live-preview';

/**
 * Bugfix after 2.25 (pack2182 A-1, flaky): a picture that finishes loading makes its line taller. In a note shorter than
 * the editor CodeMirror did not re-read the line heights (requestMeasure alone does not), positions below the picture
 * mapped to the wrong line – a drop beside it landed at the note's end.
 */
describe('remeasureContent', () => {
  it("sets CodeMirror's flag to re-read the line heights and requests a measure", () => {
    let measured = 0;
    const viewState = { mustMeasureContent: false as boolean | string };
    remeasureContent({ viewState, requestMeasure: () => measured++ } as unknown as EditorView);
    expect(viewState.mustMeasureContent).toBe(true);
    expect(measured).toBe(1);
    // A pending "refresh" stays (it measures more).
    viewState.mustMeasureContent = 'refresh';
    remeasureContent({ viewState, requestMeasure: () => measured++ } as unknown as EditorView);
    expect(viewState.mustMeasureContent).toBe('refresh');
  });

  it('only requests a measure when the internal flag is missing', () => {
    let measured = 0;
    const view = { viewState: {}, requestMeasure: () => measured++ } as unknown as EditorView;
    remeasureContent(view);
    expect((view as unknown as { viewState: object }).viewState).toEqual({});
    expect(measured).toBe(1);
  });

  it('CodeMirror still measures the line heights on that flag (guards an update of @codemirror/view)', () => {
    const require = createRequire(import.meta.url);
    const src = readFileSync(require.resolve('@codemirror/view').replace(/index\.cjs$/, 'index.js'), 'utf8');
    expect(src).toMatch(/measureContent = refresh \|\| this\.mustMeasureContent/);
  });
});
