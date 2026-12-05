/**
 * 2.36 A3: the settings pages of the module "Ask AI" (its `settingsPage` slot): the entry "Ask AI" with its sub-pages
 * (2.18.1, U-8) and their pages. Moved here from SettingsDialog, which now takes them from the register's slots.
 */
import { useEffect, type ReactNode } from 'react';
import { AudioLines, Bot, Brain, Cable, Image as ImageIcon, MessageSquare, MessagesSquare, PenLine, Wrench } from 'lucide-react';
import { can, t } from '@vault/shared';
import type { SettingsSection } from '../../components/settings-ui';
import { useAiAvailable } from '../../lib/ai';
import { aiSettingsPages, setAiSettingsPages } from '../../lib/ai-pages';
import { useApp } from '../../lib/store';
import { AiSettingsSection, AiSettingsSkeleton, prefetchAiConfig, useAiClientConfigState, type AiSettingsPage } from './AiSettings';

/** Sub-pages of "Ask AI" (2.18.1, U-8), shown below it like the register of Administration → KI. */
const AI_PAGES: { id: `ai-${AiSettingsPage}`; page: AiSettingsPage; label: string; icon: ReactNode }[] = [
  { id: 'ai-answers', page: 'answers', get label() {
    return t('Antworten');
  }, icon: <MessagesSquare size={14} /> },
  { id: 'ai-tools', page: 'tools', get label() {
    return t('Werkzeuge & Skills');
  }, icon: <Wrench size={14} /> },
  { id: 'ai-helpers', page: 'helpers', get label() {
    return t('Helfer');
  }, icon: <Bot size={14} /> },
  { id: 'ai-suggestions', page: 'suggestions', get label() {
    return t('Schreibvorschläge');
  }, icon: <PenLine size={14} /> },
  { id: 'ai-connections', page: 'connections', get label() {
    return t('Verbindungen & Kontingent');
  }, icon: <Cable size={14} /> },
  { id: 'ai-live', page: 'live', get label() {
    return t('Live-Modus');
  }, icon: <AudioLines size={14} /> },
  { id: 'ai-images', page: 'images', get label() {
    return t('Bilder');
  }, icon: <ImageIcon size={14} /> },
  { id: 'ai-memory', page: 'memory', get label() {
    return t('Gedächtnis');
  }, icon: <Brain size={14} /> },
];

/**
 * How many of the optional Ask AI pages (live, images, memory) the user gets: sent with /auth/me at the start (2.25.1,
 * Prüfbericht P2-a), else what the config said last time, else 1.
 */
const OPTIONAL_AI_PAGES_KEY = 'vault.settings.aiPages';
function optionalAiPages(): number {
  const known = aiSettingsPages();
  if (known !== null) return known;
  try {
    const n = Number(localStorage.getItem(OPTIONAL_AI_PAGES_KEY) ?? '1');
    return Number.isInteger(n) && n >= 0 && n <= 4 ? n : 1;
  } catch {
    return 1;
  }
}
function rememberOptionalAiPages(n: number) {
  setAiSettingsPages(n);
  try {
    if (localStorage.getItem(OPTIONAL_AI_PAGES_KEY) !== String(n)) localStorage.setItem(OPTIONAL_AI_PAGES_KEY, String(n));
  } catch {
    // Storage blocked: the next first open guesses again.
  }
}

export interface SettingsSlotState {
  /** Entries for the list (the module's entry and its sub-pages). */
  sections: SettingsSection[];
  /** Ids that open another one (the module's own id opens its first sub-page). */
  aliases?: Record<string, string>;
  /** The page for the active id, or null when it is not one of this module's. */
  render(active: string): ReactNode;
}

const AI_ENTRY: SettingsSection = {
  id: 'ai',
  get label() {
    return t('Ask AI');
  },
  icon: <MessageSquare size={15} />,
};

/** The hook of the slot: runs on every render of the settings dialog (open or not), always the same hooks. */
export function useAiSettingsSlot(isOpen: boolean): SettingsSlotState {
  const aiOn = useAiAvailable();
  const user = useApp((s) => s.user);
  const canOwnOnly = !aiOn && can(user, 'ai.use') && can(user, 'ai.connections');
  const activeSlot = aiOn || canOwnOnly;
  const userId = user?.id;
  // Known before the dialog is first opened (P2-a): a moment after the start, in the background.
  useEffect(() => {
    if (!activeSlot || !userId) return;
    const later = setTimeout(prefetchAiConfig, 1500);
    return () => clearTimeout(later);
  }, [activeSlot, userId]);
  const { config, loading } = useAiClientConfigState(isOpen && activeSlot);
  if (!activeSlot || (canOwnOnly && !loading && !config?.canManageOwnConnections)) return { sections: [], render: () => null };
  const pages = canOwnOnly
    ? AI_PAGES.filter((p) => p.page === 'connections' && !!config?.canManageOwnConnections)
    : AI_PAGES.filter((p) =>
        p.page === 'connections'
          ? !!config?.canManageOwnConnections
          : p.page === 'live'
            ? !!config?.live
            : p.page === 'images'
              ? !!config?.imageGen
              : p.page === 'memory'
                ? !!config?.memory
                : true,
      );
  // While the config loads, the pages that depend on it are placeholders (as many as last time), so the list below
  // does not jump when they arrive (2.25.1, B).
  const pending = loading ? Array.from({ length: canOwnOnly ? 1 : optionalAiPages() }, (_, i) => ({ id: `ai-pending-${i}`, label: '', sub: true, pending: true })) : [];
  if (config && !canOwnOnly) rememberOptionalAiPages(pages.length - 4);
  return {
    sections: [AI_ENTRY, ...pages.map((p) => ({ id: p.id, label: p.label, icon: p.icon, sub: true })), ...pending],
    aliases: { ai: canOwnOnly ? 'ai-connections' : 'ai-answers' },
    render(active) {
      const page = AI_PAGES.find((p) => p.id === active)?.page;
      if (!page) return null;
      return loading ? <AiSettingsSkeleton /> : <AiSettingsSection page={page} config={config} />;
    },
  };
}
