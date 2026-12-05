import { EditorView } from '@codemirror/view';
import { AI_REPHRASE_STYLES, t, type AiTextAction } from '@vault/shared';
import { acceptAiResult, aiResultField, changeCount, clearAiResult, fileLinkIn, insertAiResultBelow, patchAiResult, setAiResult, type AiResult, type AiResultRender } from '@vault/editor';
import type { EditorState } from '@codemirror/state';
import { api } from '../lib/connection';
import { aiAvailable } from '../lib/ai';
import { settingsNow } from '../lib/settings';
import { prompt, type MenuEntry } from '../components/ui';
import { copyText } from './EditorMenu';
import { openAiPanel, readProtected, type AiLockSource } from './ai-panel';
import { useAi } from '../screens/ai/store';
import { openGenerateImage } from '../screens/ai/images/ui';
import { parseRoute } from '../lib/router';
import { Sparkles } from 'lucide-react';
import { lucideSvg } from '../lib/lucide-dom';

/**
 * Ask AI on a selection (2.15.0, variant 1+2 chosen by the user): a menu in the selection toolbar and the context
 * menu. Translations, lists and summaries come as a card below the selection; "Korrigieren" and "Umformulieren" show
 * their changes in the text. Explaining and asking go to the AI panel with the selection.
 */

export const LANGUAGES = ['Deutsch', 'Englisch', 'Französisch', 'Spanisch', 'Italienisch'] as const;
const STYLE_NAMES: Record<(typeof AI_REPHRASE_STYLES)[number], string> = { clearer: 'Klarer', formal: 'Förmlicher', casual: 'Lockerer', shorter: 'Kürzer', longer: 'Ausführlicher' };

/** Whether the text actions are on (Ask AI set up and the user's setting). */
export const aiActionsOn = () => aiAvailable() && settingsNow().editor.aiActions !== false;

/** The text actions for a note: on, and not for a read-protected one (its text never goes to a model, S-67, Q-122). */
export const aiActionsFor = (ws: AiLockSource, path: string | null) => aiActionsOn() && !readProtected(ws, path);

/** The vault shown (text actions and pictures belong to its notes). */
const routeVault = () => {
  const route = parseRoute(location.hash);
  return route.name === 'vault' ? route.vaultId : null;
};

/** What ran for a result (for "Nochmal"). */
const runs = new Map<number, { action: AiTextAction; option?: string; label: string; path: string }>();
const controllers = new WeakMap<EditorView, { id: number; ctrl: AbortController }>();
let seq = 0;

const selected = (view: EditorView) => {
  const sel = view.state.selection.main;
  return sel.empty ? null : { from: sel.from, to: sel.to, text: view.state.sliceDoc(sel.from, sel.to) };
};

/** Runs a text action on [from, to) and streams the result into the editor. */
export async function runTextAction(view: EditorView, path: string, action: AiTextAction, option: string | undefined, label: string, range = selected(view)) {
  if (!range || !range.text.trim()) return;
  const vaultId = routeVault();
  if (!vaultId) return;
  controllers.get(view)?.ctrl.abort();
  const id = ++seq;
  const ctrl = new AbortController();
  controllers.set(view, { id, ctrl });
  runs.set(id, { action, option, label, path });
  const result: AiResult = { id, from: range.from, to: range.to, original: range.text, text: '', done: false, error: null, mode: action === 'fix' || action === 'rephrase' ? 'diff' : 'card', label };
  view.dispatch({ effects: setAiResult.of(result), selection: { anchor: range.to } });
  // The menu took the focus: back to the text, so that Esc and undo work there.
  view.focus();
  let text = '';
  let frame = 0;
  const patch = (p: Partial<AiResult>) => {
    if (view.state.field(aiResultField, false)?.id === id) view.dispatch({ effects: patchAiResult.of({ id, ...p }) });
  };
  try {
    // With the note the text comes from: the server refuses read-protected ones (S-67).
    for await (const ev of api.aiTransform({ action, text: range.text, vaultId, path, ...(option ? { option } : {}) }, ctrl.signal)) {
      if (ev.type === 'delta') {
        text += ev.text;
        // At most one update per frame while it streams.
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          patch({ text });
        });
      } else if (ev.type === 'done') patch({ text: ev.text, done: true });
      // The server's message in the language of the interface (Q-129).
      else patch({ error: t(ev.message), done: true });
    }
  } catch (e) {
    if (ctrl.signal.aborted) return;
    patch({ error: (e as Error).message, done: true });
  } finally {
    if (frame) cancelAnimationFrame(frame);
  }
}

/** A closed or replaced result stops its stream. */
export const aiResultWatcher = EditorView.updateListener.of((u) => {
  const running = controllers.get(u.view);
  if (running && u.state.field(aiResultField, false)?.id !== running.id) {
    running.ctrl.abort();
    controllers.delete(u.view);
  }
});

/** Hands the selection (and maybe a question) to the AI panel of the vault. */
function toPanel(path: string, text: string, question?: string) {
  openAiPanel({ selection: { path, text }, ...(question ? { question } : {}) });
}

async function ask(path: string, text: string) {
  toPanel(path, text);
  // Focus goes to the panel's input once it is there.
  setTimeout(() => (document.querySelector('.ai-vault-panel textarea') as HTMLTextAreaElement | null)?.focus(), 150);
}

/**
 * Where a picture made for a note goes (Q-126): after the cursor (a selection), on its own line, in the vault's link
 * format like a pasted picture (Q-1) – not always as ![[name]].
 */
export function imageEmbedChange(state: EditorState, saved: string): { from: number; insert: string } {
  const at = state.selection.main.to;
  const before = at > 0 ? state.sliceDoc(at - 1, at) : '\n';
  return { from: at, insert: `${before === '\n' ? '' : '\n'}${fileLinkIn(state, saved, true)}\n` };
}

/**
 * "Bild erzeugen …" in a note (2.17.0): the selection (or nothing) is the description; the picture goes into the note's
 * attachment folder and as an embed where the cursor is (after a selection).
 */
export function generateImageInNote(path: string, view: EditorView, text = '') {
  const vaultId = routeVault();
  if (!vaultId) return;
  openGenerateImage({
    prompt: text.trim(),
    vaultId,
    notePath: path,
    // A description taken from the note: the server checks it may go to a model (S-67).
    fromNote: !!text.trim(),
    insert: (saved) => view.dispatch({ changes: imageEmbedChange(view.state, saved) }),
  });
}

/** The menu of the text actions for the editor (with a selection) or the reading view (`readOnly`: nothing is changed). */
export function aiTextMenu(path: string, view: EditorView | null, text: string): MenuEntry[] {
  const go = (action: AiTextAction, option: string | undefined, label: string) => () => view && void runTextAction(view, path, action, option, label);
  if (!view) {
    // Reading view: everything goes to the panel.
    return [
      { label: t('Erklären'), onClick: () => toPanel(path, text, t('Erkläre den markierten Text.')) },
      { label: t('Zusammenfassen'), onClick: () => toPanel(path, text, t('Fasse den markierten Text kurz zusammen.')) },
      { label: t('Übersetzen'), items: LANGUAGES.map((l) => ({ label: t(l), onClick: () => toPanel(path, text, t('Übersetze den markierten Text ins {lang}.', { lang: t(l) })) })) },
      { label: t('Frage stellen …'), onClick: () => void ask(path, text) },
    ];
  }
  return [
    {
      label: t('Übersetzen'),
      items: [
        ...LANGUAGES.map((l) => ({ label: t(l), onClick: go('translate', l, t('Übersetzt · {lang}', { lang: t(l) })) })),
        'separator' as const,
        {
          label: t('Andere Sprache …'),
          onClick: async () => {
            const lang = await prompt({ title: t('Übersetzen'), label: t('Sprache'), placeholder: t('z. B. Niederländisch'), okLabel: t('Übersetzen') });
            if (lang?.trim() && view) void runTextAction(view, path, 'translate', lang.trim(), t('Übersetzt · {lang}', { lang: lang.trim() }));
          },
        },
      ],
    },
    { label: t('Umformulieren'), items: AI_REPHRASE_STYLES.map((s) => ({ label: t(STYLE_NAMES[s]), onClick: go('rephrase', s, t('Umformuliert · {style}', { style: t(STYLE_NAMES[s]) })) })) },
    { label: t('Korrigieren'), onClick: go('fix', undefined, t('Korrigiert')) },
    { label: t('Als Stichpunkte'), onClick: go('bullets', undefined, t('Als Stichpunkte')) },
    { label: t('Zusammenfassen'), onClick: go('summarize', undefined, t('Zusammenfassung')) },
    { label: t('Weiterschreiben'), onClick: go('continue', undefined, t('Fortsetzung')) },
    'separator',
    { label: t('Erklären'), onClick: () => toPanel(path, text, t('Erkläre den markierten Text.')) },
    { label: t('Frage stellen …'), onClick: () => void ask(path, text) },
    // A picture from the selection (2.17.0).
    { label: t('Bild daraus erzeugen …'), onClick: () => generateImageInNote(path, view, text) },
  ];
}

const SPARKLES = lucideSvg(Sparkles, { size: 14 });

/** A button of the card or bar: keeps the focus in the editor (so undo works right after it). */
function btn(label: string, onClick: () => void, cls = 'btn small', view?: EditorView): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    onClick();
    view?.focus();
  });
  return b;
}

/** Card (while streaming, and for results that are not changes) or bar below changes shown in the text. */
export const renderAiResult: AiResultRender = (view, r, { stale, diff }) => {
  const run = runs.get(r.id);
  const again = () => run && void runTextAction(view, run.path, run.action, run.option, run.label, { from: r.from, to: r.to, text: r.original });
  const root = document.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', t('Ergebnis von Ask AI'));
  const head = document.createElement('div');
  head.className = 'ai-result-head';
  head.innerHTML = SPARKLES;
  const title = document.createElement('span');
  const changes = diff ? changeCount(diff) : 0;
  title.textContent = diff ? (changes ? (changes === 1 ? t('{label} · 1 Änderung', { label: r.label }) : t('{label} · {n} Änderungen', { label: r.label, n: changes })) : t('Keine Änderungen nötig')) : r.done ? r.label : t('{label} …', { label: r.label });
  head.append(title);
  const close = btn('×', () => clearAiResult(view), 'icon-btn small ai-result-close', view);
  close.setAttribute('aria-label', t('Schließen'));
  close.title = t('Schließen (Esc)');
  head.append(close);
  root.append(head);
  if (diff) {
    root.className = 'ai-result-bar';
    const actions = document.createElement('div');
    actions.className = 'ai-result-actions';
    if (changes) actions.append(btn(t('Annehmen'), () => acceptAiResult(view), 'btn primary small', view), btn(t('Verwerfen'), () => clearAiResult(view), undefined, view));
    else actions.append(btn(t('Schließen'), () => clearAiResult(view)));
    actions.append(btn(t('Nochmal'), again));
    root.append(actions);
    return root;
  }
  root.className = 'ai-result-card';
  const body = document.createElement('div');
  body.className = 'ai-result-text';
  body.textContent = r.text || (r.done ? '' : '…');
  if (!r.error) root.append(body);
  if (r.error) {
    const err = document.createElement('div');
    err.className = 'ai-result-error';
    err.textContent = r.error;
    root.append(err);
  }
  if (stale && r.done) {
    const note = document.createElement('div');
    note.className = 'ai-result-note';
    note.textContent = t('Der markierte Text hat sich inzwischen geändert – Ersetzen geht nicht mehr.');
    root.append(note);
  }
  if (r.done) {
    const actions = document.createElement('div');
    actions.className = 'ai-result-actions';
    if (!r.error) {
      const replace = btn(t('Ersetzen'), () => acceptAiResult(view), 'btn primary small', view);
      replace.disabled = stale;
      actions.append(
        replace,
        btn(t('Darunter einfügen'), () => insertAiResultBelow(view), undefined, view),
        btn(t('Kopieren'), () => void copyText(r.text)),
      );
    }
    actions.append(btn(t('Nochmal'), again));
    if (run)
      actions.append(
        btn(t('Im Chat weiter'), () => {
          toPanel(run.path, r.original);
          useAi.setState({ draftText: '' });
        }),
      );
    root.append(actions);
  }
  return root;
};
