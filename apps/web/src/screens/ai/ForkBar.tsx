import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, GitFork } from 'lucide-react';
import { t, type AiChatDTO, type AiChatForks, type AiLiveEvent } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { Avatar, openMenu } from '../../components/ui';
import { WorkspaceContext } from '../../workspace/store';
import { LIVE_EVENT, openChat, refreshChat, useAi } from './store';
import { forkBarChips, forkBarReloadOn, forkBarShown, forkMark, forkTree, nextChipIndex, originalDeleted } from './fork-bar';

/** Debounce of live reloads of the bar (several events of one fork come together). */
const RELOAD_MS = 250;

/**
 * The fork bar under the chat's header (2.25, C2, preview 6 variant A): the original and its forks as chips, a click
 * jumps. It shows for a fork and for a chat with forks; other tabs' and users' forks come in over the live channel.
 * The chips are buttons (Tab), the arrow keys, Home and End move between them; the bar scrolls sideways on phones.
 */
export function ForkBar({ chat }: { chat: AiChatDTO }) {
  const listed = useAi((s) => s.chats.find((c) => c.id === chat.id));
  const [data, setData] = useState<{ id: string; forks: AiChatForks } | null>(null);
  const shown = forkBarShown(chat) || forkBarShown(listed) || (data?.id === chat.id && data.forks.forks.length > 0);
  const own = data?.id === chat.id ? data.forks : null;
  const bar = useRef<HTMLDivElement>(null);
  const reload = useRef<() => void>(() => undefined);
  const forkKey = `${chat.forkOf?.chatId ?? ''}|${chat.forkOf?.deleted ?? ''}|${chat.forkCount ?? 0}|${listed?.forkCount ?? 0}`;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      void api.aiChatForks(chat.id).then(
        (forks) => live && setData({ id: chat.id, forks }),
        // Gone or not readable: the bar falls back to what the chat says.
        () => undefined,
      );
    };
    reload.current = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (live) load();
      }, RELOAD_MS);
    };
    if (forkBarShown(chat) || forkBarShown(listed)) load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, forkKey]);

  // Chats in the bar: their deletion or rename reloads it; the original gone also changes this chat's line.
  const ids = useMemo(() => {
    const s = new Set<string>([chat.id]);
    if (chat.forkOf?.chatId) s.add(chat.forkOf.chatId);
    if (own?.original?.id) s.add(own.original.id);
    for (const f of own?.forks ?? []) if (f.id) s.add(f.id);
    return s;
  }, [chat.id, chat.forkOf?.chatId, own]);
  useEffect(() => {
    const on = (e: Event) => {
      const ev = (e as CustomEvent<AiLiveEvent>).detail;
      if (!forkBarReloadOn(ev, ids)) return;
      reload.current();
      // The original was deleted: this fork's line says so (its `forkOf` comes new from the server).
      if (ev.type === 'chat.deleted' && ev.chatId === chat.forkOf?.chatId) void refreshChat();
    };
    window.addEventListener(LIVE_EVENT, on);
    return () => window.removeEventListener(LIVE_EVENT, on);
  }, [ids, chat.forkOf?.chatId]);

  const chips = useMemo(() => forkBarChips(chat, own), [chat, own]);
  // 2.35 (P1b): the whole line as a tree behind a button when the bar does not show every fork.
  const tree = useMemo(() => forkTree(own), [own]);
  const shownForks = chips.filter((c) => c.kind !== 'original').length;
  const hiddenForks = (own?.forks.length ?? 0) - shownForks;
  const inLine = chips.some((c) => c.sep);
  // The chat shown in view (phones: the bar scrolls sideways).
  useEffect(() => {
    const cur = bar.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (cur && bar.current && bar.current.scrollWidth > bar.current.clientWidth) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [chips]);
  if (!shown || !chips.length) return null;

  const onKey = (e: React.KeyboardEvent) => {
    const all = [...(bar.current?.querySelectorAll<HTMLButtonElement>('.ai-fork-chip, .ai-fork-more') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextChipIndex(i < 0 ? 0 : i, all.length, e.key);
    if (next === null) return;
    e.preventDefault();
    all[next]?.focus();
  };
  return (
    <div ref={bar} className="ai-fork-bar" role="navigation" aria-label={t('Original und Forks')} onKeyDown={onKey}>
      <GitFork size={14} className="ai-fork-ic" aria-hidden />
      {chips.map((c) => [
        c.sep && (
          <span key={`${c.key}-sep`} className="ai-fork-sep" aria-hidden>
            ›
          </span>
        ),
        <button
          key={c.key}
          type="button"
          className={`ai-fork-chip is-${c.kind} ${c.current ? 'is-current' : ''} ${c.open ? '' : 'is-static'}`}
          aria-current={c.current ? 'page' : undefined}
          aria-disabled={!c.open && !c.current ? true : undefined}
          aria-label={c.label}
          title={c.label}
          data-chip={c.kind}
          onClick={() => c.open && navigate({ name: 'ai', chatId: c.open })}
        >
          {c.owner && <Avatar id={c.owner.id} name={c.owner.name} size={16} />}
          {c.head && <span className="ai-fork-k">{c.head}</span>}
          {c.path && <span className="ai-fork-path">{c.path}</span>}
          {c.text && <span className="ai-fork-t">{c.text}</span>}
        </button>,
      ])}
      {hiddenForks > 0 && (
        <button
          type="button"
          className="ai-fork-more"
          aria-haspopup="menu"
          aria-label={t('Alle Forks ({n})', { n: own?.forks.length ?? 0 })}
          title={t('Alle Forks ({n})', { n: own?.forks.length ?? 0 })}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(
              { clientX: r.right, clientY: r.bottom + 4, align: 'end' },
              tree.map((n) => ({
                // Em spaces keep the indent of the tree (normal spaces collapse).
                label: `${'\u2003'.repeat(n.depth)}${n.path ? `${n.path}  ` : ''}${n.text}`,
                checked: n.current || undefined,
                disabled: !n.open && !n.current,
                onClick: () => n.open && navigate({ name: 'ai', chatId: n.open }),
              })),
            );
          }}
        >
          {inLine ? t('Alle Forks ({n})', { n: own?.forks.length ?? 0 }) : `+${hiddenForks}`}
          <ChevronDown size={13} aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * The line under the last copied message of a fork (2.25): "Fork ab hier · darüber kopiert aus „Titel“", the title
 * opens the original (in the vault's AI panel there). The original deleted: says so, nothing to open.
 */
export function ForkMark({ chat }: { chat: AiChatDTO }) {
  const ws = useContext(WorkspaceContext);
  const m = forkMark(chat.forkOf, originalDeleted(chat.forkOf, null));
  if (!m) return null;
  const open = () => m.open && (ws ? void openChat(m.open, { stay: true }) : navigate({ name: 'ai', chatId: m.open }));
  const text = m.gone ? t('Fork ab hier · darüber kopiert aus dem gelöschten Original') : m.title ? t('Fork ab hier · darüber kopiert aus „{title}“', { title: m.title }) : t('Fork ab hier · darüber kopiert aus dem Original');
  return (
    <div className="ai-fork-mark" role="separator" aria-label={text} data-fork-mark={m.at}>
      <GitFork size={13} aria-hidden />
      <span>
        {m.open && m.title ? (
          <>
            {t('Fork ab hier · darüber kopiert aus')}{' '}
            <button type="button" className="link-btn" onClick={open} title={t('Original öffnen')}>
              {t('„{text}“', { text: m.title })}
            </button>
          </>
        ) : (
          text
        )}
      </span>
    </div>
  );
}
