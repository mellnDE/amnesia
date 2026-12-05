import { create } from 'zustand';
import { AI_APP_TITLE_MAX, t, type WidgetConfig } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { toast, toastError } from '../../../lib/store';
import { updateSettings, useSettings } from '../../../lib/settings';
import type { BlockRef } from './block-actions';

/**
 * Pins a view to "Meine Apps" (2.20 extra 3): a copy of the block's current source and state, with the answer as its
 * origin. The app keeps its own state from then on (the chat's card is not changed). A block pinned already is
 * unpinned by the same menu entry (the server also never pins one answer's block twice).
 */

const originKey = (messageId: string, block: number) => `${messageId}:${block}`;

/** Which blocks of answers are in the gallery (origin → app id), loaded once and kept up to date by these actions. */
export const usePinned = create<{ loaded: boolean; byOrigin: Record<string, string> }>(() => ({ loaded: false, byOrigin: {} }));

let loading: Promise<void> | null = null;
export function loadPinned(force = false): Promise<void> {
  if (loading && !force) return loading;
  loading = api
    .aiApps()
    .then((apps) => {
      const byOrigin: Record<string, string> = {};
      for (const a of apps) if (a.origin?.messageId && a.origin.block !== null) byOrigin[originKey(a.origin.messageId, a.origin.block)] = a.id;
      usePinned.setState({ loaded: true, byOrigin });
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

/** Removes the widgets of a deleted app from the start page (2.23: also when unpinned from the chat). */
export function dropAppFromHome(appId: string): void {
  const widgets = useSettings.getState().settings.home.widgets;
  const left = widgets.filter((w) => !(w.type === 'aiApp' && (w.config as WidgetConfig<'aiApp'>).appId === appId));
  if (left.length !== widgets.length) updateSettings({ home: { widgets: left } });
}

/** The gallery deleted an app: its chat card offers pinning again. */
export function forgetPinned(appId: string): void {
  const byOrigin = Object.fromEntries(Object.entries(usePinned.getState().byOrigin).filter(([, id]) => id !== appId));
  usePinned.setState({ byOrigin });
}

export const pinnedAppId = (ref: Pick<BlockRef, 'message' | 'block'>): string | undefined => usePinned.getState().byOrigin[originKey(ref.message.id, ref.block)];

export async function pinBlock(ref: BlockRef): Promise<void> {
  try {
    const app = await api.createAiApp({
      title: ref.title.trim().slice(0, AI_APP_TITLE_MAX) || (ref.kind === 'ui' ? t('Ansicht') : t('Mini-App')),
      kind: ref.kind,
      source: ref.source,
      state: ref.state ?? null,
      origin: { messageId: ref.message.id, block: ref.block },
    });
    usePinned.setState((s) => ({ byOrigin: { ...s.byOrigin, [originKey(ref.message.id, ref.block)]: app.id } }));
    toast(t('In „Meine Apps“ angeheftet'), 'success', 6000, { label: t('Öffnen'), run: () => navigate({ name: 'ai', chatId: null, apps: true, appId: app.id }) });
  } catch (e) {
    toastError(e);
  }
}

export async function unpinBlock(ref: BlockRef): Promise<void> {
  const id = pinnedAppId(ref);
  if (!id) return;
  try {
    await api.deleteAiApp(id);
    forgetPinned(id);
    dropAppFromHome(id);
    toast(t('Aus „Meine Apps“ entfernt'), 'success');
  } catch (e) {
    toastError(e);
    void loadPinned(true);
  }
}
