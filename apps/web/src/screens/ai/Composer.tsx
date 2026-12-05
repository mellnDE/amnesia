import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, AudioLines, Database, FileText, Folder, FolderOpen, Library, Link2, ListPlus, Lock, Mic, Paperclip, Plus, Quote, Sparkles, Square, X, Zap } from 'lucide-react';
import { noteMention, t, tn, type AiAttachment, type AiChatQueueState, type AiHelperDTO, type AiMcpPromptEntry, type AiNoteContextInput, type AiNotePick, type AiQuote, AI_QUOTE_MAX } from '@vault/shared';
import { imageSourcesToFiles, planPaste } from '@vault/editor';
import { pastedFileName } from '../../workspace/paste-files';
import { timeZone } from '../../lib/time';
import { api } from '../../lib/connection';
import { useSettings } from '../../lib/settings';
import { motionMs } from '../../lib/presence';
import { isMac } from '../../lib/util';
import { toast, toastError, useApp } from '../../lib/store';
import { openMenu, prompt } from '../../components/ui';
import { AttachmentChip } from './Message';
import { clearGoal, currentModel, PUT_TEXT_EVENT, setChatModel, stopAnswers, updateGoal, useAi, visibleMessages, type AskHow, type GoalStart } from './store';
import { bindDraft, movedToDraft, patchUploads, readDraft, saveDraft, setDraftOwner, type DraftUpload } from './drafts';
import { lastOwnQuestion, visionWarning } from './chat-ui';
import { EDIT_MESSAGE_EVENT, editLastPressed, QUOTE_EVENT } from './ai-keys';
import { VisionWarning } from './VisionWarning';
import { takeHandoff } from './handoff';
import { ThinkControl } from './ThinkControl';
import { courseCommand, courseQuestion, parseCourseCommand } from './course-command';
import { goalCommands, SlashMenu, slashItems, type SlashItem } from './SlashMenu';
import { GoalStartDialog } from './GoalStart';
import { enterAction, parseGoalCommand, serverWorkPending, waitsForApproval, type EnterAction } from './queue-goal';
import { interruptKeysFor, QueueRows } from './QueueRows';
import { GoalBar } from './GoalBar';
import { McpControl } from './McpControl';
import { EnhanceChip, ImageChip, ImageRefChip } from './images/ImageSettings';
import { McpPromptDialog, McpResourceDialog } from './McpDialogs';
import { startLive, useLive, type LiveStart } from './live/live-client';
import { ContextRing } from './ContextRing';
import { NoteMenu } from './NoteMenu';
import { autoReplaceEmojiOnColon, emojiMention, EmojiMenu } from './EmojiMenu';
// Direct import while packages/shared/src/index.ts is updated separately; identical to '@vault/shared'.
import { searchEmojis, type EmojiEntry } from '../../../../../packages/shared/src/emoji-data.js';
import { helperMentions, loadAiHelpers, matchHelpers, useAiHelpers } from './helpers';
import { MentionHighlight } from './HelperIcon';
import { addNotes, caretLater, knowledgeAsk, knowledgeAvailable, knowledgeToggle, menuChoice, noteRefs, useVaultKnowledge, vaultKnowledgeOn, type DraftNote } from './note-context';
import { updateSettings } from '../../lib/settings';
import { ArenaChip } from './Arena';
import { LibraryPicker } from './library/LibraryPicker';
import { droppedText, roomFor } from './library/logic';
import { ChatKnowledgeChips, ChatKnowledgeHost, openChatKnowledge } from './ChatKnowledge';
import { DRAFT_MAIN, DRAFT_PANEL } from './chat-knowledge-draft';
import { isForeign } from './sharing';

export { startHandoff } from './handoff';

export interface ComposerHandle {
  focus(): void;
  rect(): DOMRect | null;
  addFiles(files: File[]): void;
  /** Notes or folders as context (2.19, K1: dragged from the file tree onto the vault's panel). */
  addNotes(notes: DraftNote[]): void;
}

type Upload = DraftUpload;

/** Speech recognition of the browser (Chrome, Edge, Safari), if any. */
const Recognition: (new () => any) | undefined = typeof window !== 'undefined' ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : undefined;

/** Chat input: grows with the text, attachments (button, paste, drop, web pages), options (web search, thinking), voice input, send / stop. */
const here = () => (typeof location === 'undefined' ? '' : location.hash);

/** What goes with a question besides text and attachments: the skill called with /name. */
export interface SendExtras {
  skills?: string[];
  /** Notes and folders picked as context (2.19, K1). */
  notes?: { vaultId: string; path: string; folder?: boolean }[];
  /** Search the vaults before the answer (2.19, K2); `vaultScope`: only the panel's vault. */
  vaultKnowledge?: boolean;
  vaultScope?: string;
  /** A quoted passage of an answer (2.21). */
  quote?: AiQuote;
  /** 2.22: queued or interrupting while an answer runs, or the goal of the chat (/goal). */
  how?: AskHow;
  /** 2.28 (B2): rounds and tools allowed beforehand, from the goal's start dialog. */
  goal?: GoalStart;
}

/** No queue (yet): the rows stay mounted, so that an edit whose question was just sent is not lost. */
const NO_QUEUE: AiChatQueueState = { items: [], held: false };

export const Composer = forwardRef<
  ComposerHandle,
  {
    onSend: (text: string, attachments: AiAttachment[], extras: SendExtras) => Promise<void>;
    busy: boolean;
    centered: boolean;
    placeholder?: string;
    /** Where a live conversation starts from here shows (beta.5: the vault's panel keeps it next to the note). */
    live?: Pick<LiveStart, 'dock' | 'context'>;
    /**
     * Whose draft this input shows (drafts.ts): text and files typed but not sent stay with their chat when another
     * chat opens (Q-42), also across a remount while a chat loads. Default: the page.
     */
    draftKey?: string;
    /** The note that goes with the question (the vault's panel): counted by the context ring (2.19, K7). */
    contextNote?: AiNoteContextInput;
    /** The vault of the AI panel (2.19): its notes come first in the note menu; "Vault-Wissen" searches it. */
    vault?: { id: string; name: string };
    /** Shown right over the input, below the goal bar (the panel's context chips: they belong to the input). */
    above?: ReactNode;
  }
>(function Composer(
  { onSend, busy, centered, placeholder, live, draftKey: keyProp, contextNote, vault, above },
  ref,
) {
  const draftKey = keyProp ?? here();
  // Drafts belong to the signed-in user: another one starts with none (before they are read below).
  setDraftOwner(useApp((s) => s.user?.id ?? null));
  const [text, setText] = useState(() => readDraft(draftKey).text);
  const [uploads, setUploads] = useState<Upload[]>(() => readDraft(draftKey).uploads);
  /** The skill called with /name (a chip before the text); part of the draft. */
  const [command, setCommand] = useState<SlashItem | null>(() => readDraft(draftKey).command ?? null);
  /** Notes and folders as context (2.19, K1): chips over the input; part of the draft. */
  const [notes, setNotes] = useState<DraftNote[]>(() => readDraft(draftKey).notes ?? []);
  /** A quoted passage of an answer (2.21): a block over the input; part of the draft. */
  const [quote, setQuote] = useState<AiQuote | null>(() => readDraft(draftKey).quote ?? null);
  // Another chat (same input, new key): its draft comes in; uploads still running reach the draft they started in.
  const shownKey = useRef(draftKey);
  useLayoutEffect(() => {
    if (shownKey.current !== draftKey) {
      shownKey.current = draftKey;
      const d = readDraft(draftKey);
      setText(d.text);
      setUploads(d.uploads);
      setCommand(d.command ?? null);
      setNotes(d.notes ?? []);
      setQuote(d.quote ?? null);
    }
    return bindDraft(draftKey, setUploads);
  }, [draftKey]);
  useEffect(() => {
    saveDraft(shownKey.current, { text, uploads, command, notes, quote });
  }, [text, uploads, command, notes, quote]);
  // "Fragen" over a selected passage: a second quote is added to the first (one block, at most AI_QUOTE_MAX).
  useEffect(() => {
    const take = (e: Event) => {
      const q = (e as CustomEvent<AiQuote>).detail;
      if (!q?.text) return;
      setQuote((old) => (old ? { text: `${old.text}\n…\n${q.text}`.slice(0, AI_QUOTE_MAX), ...(old.messageId ? { messageId: old.messageId } : {}) } : { ...q, text: q.text.slice(0, AI_QUOTE_MAX) }));
      requestAnimationFrame(() => area.current?.focus());
    };
    window.addEventListener(QUOTE_EVENT, take);
    return () => window.removeEventListener(QUOTE_EVENT, take);
  }, []);
  // 2.22: the edit of a queued question came too late (it was sent as it was): its text goes into the input.
  useEffect(() => {
    if (centered) return;
    const put = (e: Event) => {
      const add = (e as CustomEvent<string>).detail;
      if (!add?.trim()) return;
      setText((old) => (old.trim() ? `${old.replace(/\s+$/, '')}\n\n${add}` : add));
      requestAnimationFrame(() => area.current?.focus());
    };
    window.addEventListener(PUT_TEXT_EVENT, put);
    return () => window.removeEventListener(PUT_TEXT_EVENT, put);
  }, [centered]);
  const [slashSel, setSlashSel] = useState(0);
  /** Esc closed the menu for this text. */
  const [slashClosed, setSlashClosed] = useState<string | null>(null);
  const skills = useAi((s) => s.skills);
  const mcpPrompts = useAi((s) => s.mcpPrompts);
  const hasMcp = useAi((s) => !!s.config?.mcp?.servers.length);
  /** An MCP prompt with arguments waits for them (dialog); the resource picker is open. */
  const [promptPick, setPromptPick] = useState<AiMcpPromptEntry | null>(null);
  const [resources, setResources] = useState(false);
  /** "Aus Dateien …" (2.23): the library's picker. */
  const [picking, setPicking] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const enterSends = useSettings((s) => s.settings.ai.enterSends);
  const whileBusy = useSettings((s) => s.settings.ai.enterWhileBusy) ?? 'queue';
  const aiSettings = useSettings((s) => s.settings.ai);
  const config = useAi((s) => s.config);
  // 2.22: the goal and the queue of the chat this input belongs to (not the centered input of a new chat).
  const goalsOn = !!config?.automation?.goals;
  const chatId = useAi((s) => (centered ? null : (s.chat?.id ?? null)));
  const goal = useAi((s) => (centered ? null : (s.chat?.goal ?? null)));
  // 2.24: a round of the goal waits for an approval card (shown in the goal bar).
  const goalWaits = useAi((s) => !centered && s.chat?.goal?.status === 'active' && waitsForApproval(s.chat?.messages));
  const queue = useAi((s) => (centered ? undefined : s.chat?.queue));
  /** The server is about to send on its own (goal turn, queued question): sending now would race it. */
  const pending = useAi((s) => !centered && serverWorkPending(s.chat));
  const draftText = useAi((s) => s.draftText);
  // Re-render when the model changes (thinking switch).
  useAi((s) => `${s.chat?.modelId}|${s.draftModel}`);
  const model = config?.models.find((m) => m.id === currentModel());
  // "Wissen für diesen Chat" (2.24): for a chat (temporary ones too), while the admin lets the AI read notes; not for
  // picture models. A new chat (R2-F07) keeps it in the input (`draft:…`) until its first message creates the chat.
  // Not someone else's chat (2.25): while a chat of the address loads, the store may still hold a shared one – asking
  // for its knowledge answered 404 in the console (R3-F05).
  const shownChat = useAi((s) => (s.chat && !isForeign(s.chat) ? s.chat.id : null));
  const knowledgeOf = shownChat ?? (vault ? DRAFT_PANEL : DRAFT_MAIN);
  const chatKnowledge = !!config?.tools.vault && model?.kind !== 'image';
  const filesOn = config?.files.enabled ?? false;
  const max = config?.files.maxPerMessage ?? 5;
  const [listening, setListening] = useState(false);
  const recognition = useRef<any>(null);

  const resize = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  };
  useLayoutEffect(resize, [text]);

  /** Says when files did not fit (at most `max` per message) instead of dropping them quietly (2.23). */
  const fit = (add: number) => {
    const r = roomFor(uploads.length, add, max);
    const warn = droppedText(r.dropped, max);
    if (warn) toast(warn, 'error');
    return r.take;
  };

  const addFiles = (files: File[]) => {
    if (!filesOn || !files.length) return;
    const room = fit(files.length);
    // The draft the files belong to (another chat may be open once they are up).
    const owner = shownKey.current;
    for (const f of files.slice(0, room)) {
      const key = `${f.name}-${Math.random()}`;
      // Pasted images are called "image.png" or have no name: "Eingefügtes Bild <time>.png" like in the vault.
      const name = pastedFileName(f, new Date(), timeZone());
      setUploads((u) => [...u, { key, name, file: null }]);
      // For a temporary chat the library's space does not apply (F1-12).
      const temporary = useAi.getState().chat?.temporary ?? useAi.getState().temporary;
      api
        .uploadAiFile(name, f, { temporary })
        .then((file) => patchUploads(owner, (u) => u.map((x) => (x.key === key ? { ...x, file } : x))))
        .catch((e) => {
          toastError(e);
          patchUploads(owner, (u) => u.filter((x) => x.key !== key));
        });
    }
  };

  /** Files of the library (2.23): attached as they are, nothing is uploaded again. */
  const addAttachments = (files: AiAttachment[]) => {
    const fresh = files.filter((f) => !uploads.some((u) => u.file?.id === f.id));
    const take = fit(fresh.length);
    if (take) setUploads((u) => [...u, ...fresh.slice(0, take).map((file) => ({ key: file.id, name: file.name, file }))]);
  };

  const addUrl = async () => {
    const url = await prompt({ title: t('Webseite hinzufügen'), label: t('Adresse'), placeholder: 'https://…', okLabel: t('Hinzufügen'), hint: t('Der Text der Seite wird der Nachricht angehängt.') });
    if (!url?.trim()) return;
    const clean = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    const key = `url-${Math.random()}`;
    const owner = shownKey.current;
    setUploads((u) => [...u, { key, name: clean.replace(/^https?:\/\//, ''), file: null }]);
    api
      .attachAiUrl(clean)
      .then((file) => patchUploads(owner, (u) => u.map((x) => (x.key === key ? { ...x, file } : x))))
      .catch((e) => {
        toastError(e);
        patchUploads(owner, (u) => u.filter((x) => x.key !== key));
      });
  };

  // Suggestions put their text into the input.
  useEffect(() => {
    if (draftText === null) return;
    setText(draftText);
    useAi.setState({ draftText: null });
    // Only while the input still holds the suggestion (B-1: typing in between keeps its caret).
    caretLater(() => area.current, draftText, 'end', { before: area.current?.value });
  }, [draftText]);
  // "In neuem Chat verwenden" of the page "Dateien" (2.23): the files come into the new chat's input.
  const draftFiles = useAi((s) => (centered || !s.chat ? s.draftFiles : null));
  useEffect(() => {
    if (!draftFiles) return;
    useAi.setState({ draftFiles: null });
    if (filesOn) addAttachments(draftFiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftFiles]);

  const toggleVoice = () => {
    if (!Recognition) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const r = new Recognition();
    const base = text ? `${text.replace(/\s+$/, '')} ` : '';
    r.lang = document.documentElement.lang || navigator.language;
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e: any) => {
      let said = '';
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      setText(base + said.trimStart());
    };
    r.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toastError(new Error(t('Kein Zugriff auf das Mikrofon')));
    };
    r.onend = () => {
      setListening(false);
      recognition.current = null;
      area.current?.focus();
    };
    recognition.current = r;
    setListening(true);
    r.start();
  };
  useEffect(() => () => recognition.current?.abort(), []);

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    rect: () => box.current?.getBoundingClientRect() ?? null,
    addFiles,
    addNotes: (add: DraftNote[]) => setNotes((n) => addNotes(n, add)),
  }));

  // Coming from Spotlight: glide from the search field to the chat input.
  useLayoutEffect(() => {
    const from = takeHandoff();
    const el = box.current;
    if (!from || !el || !motionMs(1)) return;
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const sx = from.width / to.width;
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scaleX(${sx})`, borderRadius: '999px' },
        { transform: 'none', borderRadius: getComputedStyle(el).borderRadius },
      ],
      { duration: motionMs(380), easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
    el.classList.add('from-spotlight');
    setTimeout(() => el.classList.remove('from-spotlight'), 420);
  }, []);

  // Ready again: back into the input – unless a live conversation or a dialog above the chat has the focus. The live
  // answers end one by one and the chat's input remounts once the chat exists; taking the focus then pulled it out of
  // the conversation's sheet, and Escape typed into the input stopped the answer instead of ending the call (2.18.1).
  useEffect(() => {
    if (busy || useLive.getState().open || document.activeElement?.closest('[role="dialog"], [aria-modal="true"]')) return;
    area.current?.focus();
  }, [busy]);

  // The /-menu: a slash at the start, no space yet (the name is still being typed).
  const slashQuery = /^\/\S*$/.test(text) && slashClosed !== text && (!!config?.skills?.enabled || mcpPrompts.length > 0 || goalsOn) ? text.slice(1) : null;
  const promptItems: SlashItem[] = mcpPrompts.map((p) => ({ kind: 'prompt', id: `${p.serverId}/${p.name}`, name: p.name, description: p.description ?? p.title ?? '', group: t('MCP · {server}', { server: p.serverName }) }));
  // The commands of the input (2.22, /goal) come first, in their own group.
  const slash = slashQuery === null ? [] : slashItems(skills, slashQuery, promptItems, [...(goalsOn ? goalCommands(goal) : []), courseCommand()]);

  // The note menu (2.19, K1): `@` or `[[` before the caret; the server searches the names (the panel's vault first).
  const [caret, setCaret] = useState(0);
  const [noteClosed, setNoteClosed] = useState<string | null>(null);
  const [noteSel, setNoteSel] = useState(0);
  const [picks, setPicks] = useState<{ q: string; items: AiNotePick[] } | null>(null);
  // 2.32 (F): helpers in the same menu (an `@` only), above the notes; taken as "@Name " into the text. A helper's full
  // name followed by a blank ends the query (F-16): what is typed after it is no part of the name.
  const allHelpers = useAiHelpers((st) => st.helpers);
  useEffect(() => {
    void loadAiHelpers();
  }, []);
  const usableHelpers = useMemo(() => allHelpers.filter((h) => h.usable), [allHelpers]);
  const helperNames = useMemo(() => usableHelpers.map((h) => h.name), [usableHelpers]);
  const mentions = useMemo(() => (model?.kind === 'image' ? [] : helperMentions(text, usableHelpers)), [text, usableHelpers, model?.kind]);
  const mention = slashQuery === null && model?.kind !== 'image' ? noteMention(text, caret, { helpers: helperNames }) : null;
  const mentionKey = mention ? `${mention.from}:${mention.query}` : null;
  const noteMenu = mention && noteClosed !== `${text}|${caret}` ? mention : null;
  useEffect(() => {
    if (!noteMenu) return;
    const q = noteMenu.query;
    const timer = setTimeout(() => {
      api.aiNotePicks(q, vault?.id).then(
        (items) => setPicks({ q, items }),
        () => setPicks({ q, items: [] }),
      );
    }, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionKey, !!noteMenu, vault?.id]);
  const noteItems = noteMenu && picks ? picks.items : [];
  const helperItems = noteMenu?.trigger === '@' && model?.kind !== 'image' ? matchHelpers(allHelpers, noteMenu.query).slice(0, 5) : [];
  const menuCount = helperItems.length + noteItems.length;
  const pickHelper = (h: AiHelperDTO) => {
    if (!noteMenu) return;
    const insert = `@${h.name} `;
    const next = text.slice(0, noteMenu.from) + insert + text.slice(caret);
    setText(next);
    setNoteSel(0);
    caretLater(() => area.current, next, noteMenu.from + insert.length, { before: text, done: setCaret });
  };
  const pickNote = (item: AiNotePick) => {
    if (!noteMenu || item.locked) return;
    const next = text.slice(0, noteMenu.from) + text.slice(caret).replace(/^\]\]/, '');
    setText(next);
    setNotes((n) => addNotes(n, [item]));
    setNoteSel(0);
    setPicks(null);
    // B-1 (2.19.1): only while nothing was typed since – fast typing after Enter came before the frame and was scrambled.
    caretLater(() => area.current, next, noteMenu.from, { before: text, done: setCaret });
  };
  const [emojiClosed, setEmojiClosed] = useState<string | null>(null);
  const [emojiSel, setEmojiSel] = useState(0);
  const emojiMatch = slashQuery === null && !noteMenu ? emojiMention(text, caret) : null;
  const emojiMenu = emojiMatch && emojiClosed !== `${text}|${caret}` ? emojiMatch : null;
  const emojiItems = useMemo(() => (emojiMenu ? searchEmojis(emojiMenu.query, 12) : []), [emojiMenu?.query]);
  const emojiMenuOpen = !!emojiMenu && emojiItems.length > 0;
  const pickEmoji = (item: EmojiEntry) => {
    if (!emojiMenu) return;
    const next = text.slice(0, emojiMenu.from) + item.emoji + text.slice(caret);
    setText(next);
    setEmojiSel(0);
    caretLater(() => area.current, next, emojiMenu.from + item.emoji.length, { before: text, done: setCaret });
  };
  /** "Notiz hinzufügen …" in the "+" menu (also on phones, where nothing can be dragged): an `@` opens the menu. */
  const startMention = () => {
    const el = area.current;
    const at = el?.selectionStart ?? text.length;
    const before = text.slice(0, at);
    const insert = before && !/\s$/.test(before) ? ' @' : '@';
    const next = before + insert + text.slice(at);
    setText(next);
    caretLater(() => el ?? null, next, at + insert.length, { before: text, done: setCaret });
  };
  // "Vault-Wissen" (2.19, K2): search the vaults before the answer – remembered per place (panel / AI mode). The
  // switch "Vor jeder Antwort suchen" sits in the tools menu (B-16).
  const prefs = useSettings((s) => s.settings);
  const folders = useAi((s) => s.folders);
  const knowledgeFolder = useAi((s) => (vault ? null : (s.chat?.folderId ?? s.draftFolder)));
  useVaultKnowledge((s) => s.folder);
  const place = vault ? 'panel' : 'ai';
  const knowledgeOn = vaultKnowledgeOn(place, knowledgeFolder, folders, prefs);
  const toggleKnowledge = () => {
    const change = knowledgeToggle(place, knowledgeFolder, folders, prefs);
    if ('folder' in change) useVaultKnowledge.setState({ folder: change.folder });
    else updateSettings({ ai: change.setting });
  };
  /** A prompt's text goes into the input (editable before sending). */
  const usePrompt = (text: string) => {
    setText(text);
    setPromptPick(null);
    caretLater(() => area.current, text, 'end', { before: area.current?.value });
  };
  /** /goal pause, resume, clear: done at once (they act on the chat's goal). */
  const runGoalCommand = (kind: 'pause' | 'resume' | 'clear') => {
    if (!goal) return void toast(t('Dieser Chat hat kein Ziel.'));
    if (kind === 'clear') void clearGoal();
    else void updateGoal({ status: kind === 'pause' ? 'paused' : 'active' });
  };
  const pick = (item: SlashItem) => {
    setSlashSel(0);
    if (item.kind === 'command') {
      if (item.id === 'kurs') {
        // 2.26 (T5): the topic is written after the command.
        const next = '/kurs ';
        setText(next);
        caretLater(() => area.current, next, 'end', { before: area.current?.value });
        return;
      }
      if (item.id === 'goal') {
        // The goal is written after the command.
        const next = '/goal ';
        setText(next);
        caretLater(() => area.current, next, 'end', { before: area.current?.value });
      } else {
        setText('');
        runGoalCommand(item.id === 'goal pause' ? 'pause' : item.id === 'goal resume' ? 'resume' : 'clear');
      }
      return;
    }
    if (item.kind === 'prompt') {
      const entry = mcpPrompts.find((p) => `${p.serverId}/${p.name}` === item.id);
      setText('');
      if (!entry) return;
      if (entry.arguments.length) setPromptPick(entry);
      else
        void api
          .aiMcpPrompt(entry.serverId, entry.name, {})
          .then(usePrompt)
          .catch(toastError);
      return;
    }
    setCommand(item);
    setText('');
    requestAnimationFrame(() => area.current?.focus());
  };

  const ready = uploads.every((u) => u.file);
  // A picture for a model that does not see pictures: said before sending, with a model that would (Q-46).
  const blind = visionWarning(uploads.flatMap((u) => (u.file ? [u.file] : [])), model, config?.models ?? []);
  const knowledgeShown = knowledgeAvailable(config, model);
  const hasContent = !!text.trim() || uploads.length > 0 || !!command || noteRefs(notes).length > 0 || !!quote;
  // 2.22: while an answer runs (or the server is about to send) a question is queued or interrupts it – never sent
  // beside it (the server allows one answer at a time). Not for image models (their questions are not queued).
  const autoBusy = (busy || pending) && !!chatId && model?.kind !== 'image';
  const goalCmd = goalsOn && !command ? parseGoalCommand(text) : null;
  const canSend = ready && hasContent && (!busy || autoBusy || !!goalCmd);
  /** 2.28 (B2): "/goal …" opens the start dialog with the goal; it starts from there (`startGoal`). */
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  /** `how`: what the key pressed asks for; the send button does what Enter does. */
  const submit = async (how: EnterAction = 'send', start?: { goal: string; settings: GoalStart }) => {
    if (!start && (!canSend || !how)) return;
    const courseTopic = !command ? parseCourseCommand(text) : null;
    if (courseTopic === '') return void toast(t('Schreib das Thema hinter /kurs, z. B. „/kurs Grundlagen Netzwerke“.'));
    if (goalCmd) {
      if (goalCmd.kind === 'empty') return void toast(t('Schreib das Ziel hinter /goal, z. B. „/goal Räume die Inbox auf“.'));
      if (goalCmd.kind !== 'set') {
        setText('');
        return runGoalCommand(goalCmd.kind);
      }
      if (!start && !goalCmd.quick) return setGoalDraft(goalCmd.goal);
    }
    const mode: AskHow | null = goalCmd || start ? 'goal' : autoBusy ? (how === 'send' ? whileBusy : how) : null;
    const content = start ? start.goal : goalCmd?.kind === 'set' ? goalCmd.goal : courseTopic ? courseQuestion(courseTopic) : text.trim();
    // "/goal! …" starts with the tools last chosen in the dialog.
    const goalSettings: GoalStart | undefined = start?.settings ?? (goalCmd?.kind === 'set' && goalCmd.quick ? { allowedTools: aiSettings.goalTools ?? [] } : undefined);
    const attachments = uploads.map((u) => u.file!).filter(Boolean);
    const called = command;
    const picked = notes;
    const quoted = quote;
    recognition.current?.stop();
    setText('');
    setUploads([]);
    setCommand(null);
    setNotes([]);
    setQuote(null);
    try {
      const refs = noteRefs(picked);
      await onSend(content, attachments, {
        ...(called?.kind === 'skill' ? { skills: [called.id] } : {}),
        ...(refs.length ? { notes: refs } : {}),
        ...knowledgeAsk(knowledgeShown, knowledgeOn, vault?.id),
        ...(quoted ? { quote: quoted } : {}),
        ...(mode ? { how: mode } : {}),
        ...(goalSettings ? { goal: goalSettings } : {}),
      });
    } catch (e) {
      // Keep what was typed when sending failed – unless it went into a new chat's draft (the chat was deleted, Q-58).
      if (movedToDraft(e)) return;
      setText(content);
      setUploads(attachments.map((a) => ({ key: a.id, name: a.name, file: a })));
      setCommand(called);
      setNotes(picked);
      setQuote(quoted);
      // The goal goes back with its command.
      if (mode === 'goal') setText(`/goal ${content}`);
    }
  };

  const sendKey = enterSends ? t('Enter senden · Shift+Enter neue Zeile') : t('{mod}+Enter senden', { mod: isMac() ? '⌘' : t('Strg') });
  const interruptKeys = interruptKeysFor(enterSends, whileBusy);
  /** While busy: the key that queues (or interrupts) as the user set it, and the one for the other. */
  const busyKey = autoBusy
    ? whileBusy === 'queue'
      ? t('Einreihen ({key}) · {other} sendet sofort', { key: enterSends ? 'Enter' : `${isMac() ? '⌘' : t('Strg')}+Enter`, other: interruptKeys.join('+') })
      : t('Jetzt senden ({key}) · {other} reiht ein', { key: interruptKeys.join('+'), other: interruptKeysFor(enterSends, 'queue').join('+') })
    : null;
  return (
    <>
    {/* The chat's goal over the input (2.22). */}
    {!centered && <GoalBar key={chatId ?? ''} goal={goal} approval={goalWaits} />}
    {goalDraft !== null && (
      <GoalStartDialog
        goal={goalDraft}
        onClose={() => setGoalDraft(null)}
        onStart={(g, settings) => {
          setGoalDraft(null);
          void submit('send', { goal: g, settings });
        }}
      />
    )}
    {above}
    <form
      ref={box}
      className={`ai-composer ${centered ? 'is-centered' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit('send');
      }}
      onDragOver={(e) => {
        if (filesOn && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          box.current?.classList.add('is-dragover');
        }
      }}
      onDragLeave={() => box.current?.classList.remove('is-dragover')}
      onDrop={(e) => {
        box.current?.classList.remove('is-dragover');
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        addFiles([...e.dataTransfer.files]);
      }}
    >
      {slashQuery !== null && (
        <SlashMenu
          items={slash}
          sel={Math.min(slashSel, Math.max(0, slash.length - 1))}
          query={slashQuery}
          hasAny={skills.some((k) => k.active) || mcpPrompts.length > 0}
          onPick={pick}
          onHover={setSlashSel}
        />
      )}
      {noteMenu && (
        <NoteMenu
          items={noteItems}
          helpers={helperItems}
          sel={Math.min(noteSel, Math.max(0, menuCount - 1))}
          query={noteMenu.query}
          loading={!picks || picks.q !== noteMenu.query}
          onPick={pickNote}
          onPickHelper={pickHelper}
          onHover={setNoteSel}
        />
      )}
      {emojiMenuOpen && (
        <EmojiMenu
          items={emojiItems}
          sel={Math.min(emojiSel, emojiItems.length - 1)}
          query={emojiMenu.query}
          onPick={pickEmoji}
          onHover={setEmojiSel}
        />
      )}
      {!centered && !!chatId && <QueueRows key={chatId} queue={queue ?? NO_QUEUE} busy={busy} interruptKeys={whileBusy === 'queue' ? interruptKeys : null} />}
      {/* The chat's own knowledge (2.24): stays for every question until removed. */}
      {chatKnowledge && <ChatKnowledgeChips chatId={knowledgeOf} />}
      {quote && (
        <div className="ai-quote" aria-label={t('Zitat')}>
          <Quote size={13} aria-hidden />
          <span className="ai-quote-text">{quote.text}</span>
          <button type="button" className="chip-x" aria-label={t('Zitat entfernen')} title={t('Zitat entfernen')} onClick={() => setQuote(null)}>
            <X size={12} />
          </button>
        </div>
      )}
      {command && (
        <div className="ai-command">
          <span className="ai-skill-chip" title={command.description}>
            <Sparkles size={13} />
            {command.name}
            <button type="button" className="chip-x" aria-label={t('Skill „{name}“ entfernen', { name: command.name })} onClick={() => setCommand(null)}>
              <X size={12} />
            </button>
          </span>
        </div>
      )}
      {promptPick && <McpPromptDialog entry={promptPick} onDone={usePrompt} onClose={() => setPromptPick(null)} />}
      {resources && <McpResourceDialog onClose={() => setResources(false)} onPick={(file) => addAttachments([file])} />}
      {picking && <LibraryPicker exclude={new Set(uploads.flatMap((u) => (u.file ? [u.file.id] : [])))} onPick={addAttachments} onClose={() => setPicking(false)} />}
      {model?.kind === 'image' && <ImageRefChip model={model} />}
      {notes.length > 0 && (
        <div className="ai-attachments ai-note-chips" aria-label={t('Notizen als Kontext')}>
          {notes.map((n) => (
            <span
              key={`${n.vaultId}|${n.kind}|${n.path}`}
              className={`ai-attachment ai-note-chip ${n.locked ? 'is-locked' : ''}`}
              title={n.locked ? t('Geschützt – wird nicht gesendet') : `${n.vaultName}/${n.path}`}
            >
              {n.locked ? <Lock size={16} className="kind" /> : n.kind === 'folder' ? <Folder size={16} className="kind" /> : <FileText size={16} className="kind" />}
              <span className="ai-attachment-name">
                {n.title}
                <span className="sub">
                  {n.locked
                    ? t('geschützt · ausgelassen')
                    : n.kind === 'folder'
                      ? n.count !== undefined
                        ? t('Ordner · {notes}', { notes: tn(n.count, '1 Notiz', '{n} Notizen') })
                        : t('Ordner · {vault}', { vault: n.vaultName })
                      : t('Notiz · {vault}', { vault: n.vaultName })}
                </span>
              </span>
              <button type="button" className="ai-attachment-remove" aria-label={t('„{name}“ entfernen', { name: n.title })} onClick={() => setNotes((x) => x.filter((y) => y !== n))}>
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
      {uploads.length > 0 && (
        <div className="ai-attachments">
          {uploads.map((u) => (
            <AttachmentChip
              key={u.key}
              a={u.file ?? { id: '', name: u.name, mime: '', size: 0, kind: 'text' }}
              busy={!u.file}
              warn={blind && u.file?.kind === 'image' ? t('{model} sieht keine Bilder', { model: blind.model.name }) : undefined}
              onRemove={() => setUploads((x) => x.filter((y) => y.key !== u.key))}
            />
          ))}
        </div>
      )}
      <VisionWarning
        warning={blind}
        onSwitch={(id) => {
          const chat = useAi.getState().chat;
          if (chat) void setChatModel(chat.id, id);
          else useAi.setState({ draftModel: id });
        }}
      />
        <div className="ai-input-wrap">
          <MentionHighlight text={text} mentions={mentions} area={area} />
          <textarea
            ref={area}
            className="ai-input"
            rows={1}
            value={text}
            placeholder={autoBusy && busy && whileBusy === 'queue' ? t('Nachricht einreihen …') : (placeholder ?? (model?.kind === 'image' ? t('Beschreibe das Bild …') : t('Frag mich etwas …')))}
            aria-label={t('Nachricht an die KI')}
            aria-description={busyKey ?? sendKey}
            aria-expanded={slashQuery !== null || !!noteMenu || emojiMenuOpen}
            aria-controls={slashQuery !== null ? 'ai-slash-menu' : noteMenu ? 'ai-note-menu' : emojiMenuOpen ? 'ai-emoji-menu' : undefined}
            aria-activedescendant={
              slashQuery !== null && slash.length
                ? `ai-slash-${Math.min(slashSel, slash.length - 1)}`
                : noteMenu && menuCount
                  ? `ai-note-${Math.min(noteSel, menuCount - 1)}`
                  : emojiMenuOpen
                    ? `ai-emoji-${Math.min(emojiSel, emojiItems.length - 1)}`
                    : undefined
            }
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onChange={(e) => {
              const raw = e.target.value;
              const nextCaret = e.target.selectionStart ?? raw.length;
              const composing = !!(e.nativeEvent as { isComposing?: boolean } | undefined)?.isComposing;
              const replaced = !composing ? autoReplaceEmojiOnColon(text, raw, nextCaret) : null;
              setNoteSel(0);
              setSlashSel(0);
              setEmojiSel(0);
              if (replaced) {
                setText(replaced.text);
                caretLater(() => area.current, replaced.text, replaced.caret, { before: raw, done: setCaret });
                return;
              }
              setCaret(nextCaret);
              setText(raw);
            }}
            onPaste={(e) => {
              // Same rules as the editor (paste.ts): files also from `items` (WKWebView/Safari), images that only come as HTML; text stays text.
              if (!filesOn) return;
              const plan = planPaste(e.clipboardData, { markdown: false });
              if (!plan || plan.kind === 'text') return;
              e.preventDefault();
              if (plan.kind === 'files') addFiles(plan.files);
              else void imageSourcesToFiles(plan.srcs).then(addFiles);
            }}
            onKeyDown={(e) => {
              // The note menu (2.19, K1): ↑/↓, Enter/Tab take the entry, Esc closes it for this text.
              if (noteMenu) {
                const n = menuCount;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                  if (n) setNoteSel((i) => (Math.min(i, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                return;
              }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                  const sel = Math.min(noteSel, Math.max(0, n - 1));
                  if (sel < helperItems.length) {
                    e.preventDefault();
                    pickHelper(helperItems[sel]);
                    return;
                  }
                  // Only an entry of the search for what is typed now (not one of the search before, still on screen).
                  const choice = menuChoice(picks, noteMenu.query, sel - helperItems.length);
                  if (choice === 'wait' || (choice && choice.locked)) {
                    e.preventDefault();
                    return;
                  }
                  if (choice) {
                    e.preventDefault();
                    pickNote(choice);
                    return;
                  }
                }
                if (e.key === 'Escape') {
                e.preventDefault();
                  e.stopPropagation();
                  setNoteClosed(`${text}|${caret}`);
                return;
              }
            }
              if (slashQuery !== null) {
                const n = slash.length;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (n) setSlashSel((i) => (Math.min(i, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                  return;
                }
                if ((e.key === 'Enter' || e.key === 'Tab') && n && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pick(slash[Math.min(slashSel, n - 1)]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setSlashClosed(text);
                  return;
                }
              }
              if (emojiMenuOpen) {
                const n = emojiItems.length;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setEmojiSel((i) => (Math.min(i, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                  return;
                }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pickEmoji(emojiItems[Math.min(emojiSel, n - 1)]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEmojiClosed(`${text}|${caret}`);
                  return;
                }
              }
              // Backspace right after "@Name" (or "@Name ") of a helper takes the whole name, like a chip (F-16).
              if (e.key === 'Backspace' && !e.nativeEvent.isComposing && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
                const at = e.currentTarget.selectionStart ?? 0;
                const hit = mentions.find((m) => at === m.to || (at === m.to + 1 && text[m.to] === ' '));
                if (hit) {
                  e.preventDefault();
                  const next = text.slice(0, hit.from) + text.slice(at);
                  setText(next);
                  caretLater(() => area.current, next, hit.from, { before: text, done: setCaret });
                  return;
                }
              }
              // Backspace at the very start takes the skill chip away.
              if (e.key === 'Backspace' && command && !text && e.currentTarget.selectionStart === 0) {
              e.preventDefault();
                setCommand(null);
              return;
            }
              // … and then the last note chip (2.19, K1).
              if (e.key === 'Backspace' && !command && notes.length && !text && e.currentTarget.selectionStart === 0) {
              e.preventDefault();
                setNotes((x) => x.slice(0, -1));
              return;
            }
              // Shift+Esc is "into the input" (ai-keys.ts), not "stop".
              if (e.key === 'Escape' && !e.shiftKey && busy) {
              e.preventDefault();
                void stopAnswers();
              return;
            }
              // ↑ in the empty input edits the last own question (like ChatGPT and the Claude app, Q-53).
              if (!busy && editLastPressed(e.nativeEvent, { text, attachments: uploads.length + (command ? 1 : 0) + notes.length, composing: e.nativeEvent.isComposing })) {
                const last = lastOwnQuestion(visibleMessages(useAi.getState().chat));
                if (last) {
                  e.preventDefault();
                  window.dispatchEvent(new CustomEvent(EDIT_MESSAGE_EVENT, { detail: last.id }));
                }
              return;
            }
              // 2.22: while an answer runs, Enter queues (or interrupts, as set) and Ctrl/⌘+Enter does the other.
              const action = enterAction({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing }, { enterSends, whileBusy, busy: autoBusy });
              if (!action) return;
            e.preventDefault();
              void submit(action);
            }}
          />
        </div>
      <div className="ai-composer-bar">
        {/* Until the config is there: room for „+“ and the tools chip instead of the send hint that went again (2.25.1,
            Prüfbericht P6-c). The chip class hides the hint as a real chip does. */}
        {!config && (
          <>
            <span className="skel skel-bar ai-composer-skel-btn" aria-hidden />
            <span className="skel skel-bar ai-chip ai-composer-skel-chip" aria-hidden />
          </>
        )}
        {(filesOn || chatKnowledge) && (
          <>
            <button
              type="button"
              className="icon-btn"
              title={t('Anhängen')}
              aria-label={t('Anhängen')}
              disabled={filesOn ? uploads.length >= max && !chatKnowledge : false}
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const full = uploads.length >= max;
                openMenu({ clientX: r.left, clientY: r.top - 4 }, [
                  ...(filesOn && !full
                    ? [
                        { label: t('Datei hochladen …'), icon: <Paperclip size={14} />, onClick: () => fileInput.current?.click() },
                        { label: t('Aus Dateien …'), icon: <FolderOpen size={14} />, onClick: () => setPicking(true) },
                        { label: t('Webseite hinzufügen …'), icon: <Link2 size={14} />, onClick: () => void addUrl() },
                      ]
                    : []),
                  ...(filesOn && !full && model?.kind !== 'image' ? [{ label: t('Notiz hinzufügen …'), icon: <FileText size={14} />, onClick: startMention }] : []),
                  ...(filesOn && !full && hasMcp ? [{ label: t('Aus MCP anhängen …'), icon: <Database size={14} />, onClick: () => setResources(true) }] : []),
                  // 2.24: knowledge that stays for the whole chat (not only this question).
                  ...(chatKnowledge ? [...(filesOn && !full ? ['separator' as const] : []), { label: t('Wissen für diesen Chat …'), icon: <Library size={14} />, onClick: () => openChatKnowledge(knowledgeOf) }] : []),
                ]);
              }}
            >
              <Plus size={18} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept={config?.images ? undefined : '.txt,.md,.markdown,.csv,.json,.pdf,.docx,.xlsx,.pptx,.xml,.html,.js,.ts,.py,.yaml,.yml,.toml,.sql,.sh'}
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </>
        )}
        {/* An image model: its picture settings instead of tools and thinking (2.17.0). */}
        {model?.kind === 'image' ? (
          <>
            <ImageChip model={model} />
            <EnhanceChip />
          </>
        ) : (
          <>
            <McpControl
              knowledge={knowledgeShown ? { on: knowledgeOn, toggle: toggleKnowledge, title: vault ? t('Vor jeder Antwort in diesem Vault suchen') : t('Vor jeder Antwort in deinen Vaults suchen'), desc: vault ? t('durchsucht den offenen Vault automatisch und zitiert') : t('durchsucht die Vaults automatisch und zitiert') } : undefined}
            />
            {model?.thinking && <ThinkControl model={model} />}
            <ArenaChip />
          </>
        )}
        <span className="ai-composer-hint hide-mobile">{sendKey}</span>
        <div className="spacer" />
        {Recognition && (
          <button
            type="button"
            className={`icon-btn ai-mic ${listening ? 'is-on' : ''}`}
            title={listening ? t('Diktat beenden') : t('Diktieren')}
            aria-label={listening ? t('Diktat beenden') : t('Diktieren')}
            aria-pressed={listening}
            onClick={toggleVoice}
          >
            <Mic size={17} />
          </button>
        )}
        {config?.live && model?.kind !== 'image' && !busy && (
          <button
            type="button"
            className="icon-btn ai-live-btn"
            title={t('Live-Gespräch')}
            aria-label={t('Live-Gespräch starten')}
            onClick={() => void startLive({ chatId: useAi.getState().chat?.id ?? null, modelId: currentModel(), temporary: useAi.getState().chat?.temporary ?? useAi.getState().temporary, ...live })}
          >
            <AudioLines size={17} />
          </button>
        )}
        {/* How full the model's context window will be (2.19, K7). */}
        {model?.kind !== 'image' && <ContextRing text={text} attachments={uploads.flatMap((u) => (u.file ? [u.file.id] : []))} note={contextNote} notes={noteRefs(notes)} busy={busy} />}
        {busy ? (
          <>
            <button type="button" className="ai-send is-stop" title={goal?.status === 'active' ? t('Stoppen (pausiert das Ziel)') : t('Stoppen')} aria-label={t('Antwort stoppen')} onClick={() => void stopAnswers()}>
              <Square size={13} fill="currentColor" />
            </button>
            {/* Typed while it answers: queue it (or send it now, as set) – next to the stop button. */}
            {autoBusy && hasContent && (
              <button type="submit" className="ai-send" title={busyKey ?? undefined} aria-label={whileBusy === 'queue' ? t('Einreihen') : t('Jetzt senden')} disabled={!canSend}>
                {whileBusy === 'queue' ? <ListPlus size={18} /> : <Zap size={18} />}
              </button>
            )}
          </>
        ) : (
          <button type="submit" className="ai-send" title={t('Senden')} aria-label={t('Senden')} disabled={!canSend}>
            <ArrowUp size={18} />
          </button>
        )}
      </div>
    </form>
    <ChatKnowledgeHost chatId={chatKnowledge ? knowledgeOf : null} />
    </>
  );
});
