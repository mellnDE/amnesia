/**
 * 2.36 A3: the places in the app a module fills besides its pill entry and screen (manifest `slots`): its pages in
 * Einstellungen (`settingsPage`) and its tab in Administration (`adminPage`). The settings dialog and the admin page take
 * them from here instead of hard-wired entries. Kept apart from ./registry so the shell does not load these pages.
 */
import type { ReactNode } from 'react';
import { can, t, type UserDTO } from '@vault/shared';
import { useAiSettingsSlot, type SettingsSlotState } from '../screens/ai/AiSettingsSlot';
import { AiTab } from '../screens/AdminAi';

export type { SettingsSlotState };

export interface SettingsSlot {
  moduleId: string;
  /** Placed right after this core section of the list. */
  after: string;
  /** A hook: the dialog calls every slot's hook on every render, in this list's fixed order. */
  useSlot(isOpen: boolean): SettingsSlotState;
}

export interface AdminSlot {
  moduleId: string;
  /** Its own address `#/admin/<tab>[/<page>]`. */
  tab: string;
  /** Placed right after this core tab. */
  after: string;
  label(): string;
  allowed(user: UserDTO | null): boolean;
  render(props: { page?: string; onPage(page?: string): void }): ReactNode;
}

export const SETTINGS_SLOTS: readonly SettingsSlot[] = [{ moduleId: 'ai', after: 'spotlight', useSlot: useAiSettingsSlot }];

export const ADMIN_SLOTS: readonly AdminSlot[] = [
  {
    moduleId: 'ai',
    // The address stays #/admin/ki/<page> (beta.4).
    tab: 'ki',
    after: 'server',
    label: () => t('Ask AI'),
    allowed: (user) => can(user, 'admin.settings'),
    render: ({ page, onPage }) => <AiTab page={page} onPage={(p) => onPage(p)} />,
  },
];
