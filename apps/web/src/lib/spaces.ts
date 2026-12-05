import { t, type HomeSpace } from '@vault/shared';
import { confirm } from '../components/ui';
import { openSpace } from './navigation';
import { navigate, parseRoute, useRoute } from './router';
import { settingsNow, updateSettings, useSettings } from './settings';
import { toast } from './store';

/** Own spaces (2.33) and what you can do with them (2.34): create, change, delete, reorder. */
export const MAX_SPACES = 20;

/** Localized label of a space (the built-in default space keeps `'Startseite'` in storage and translates at render). */
export function spaceDisplayName(sp: { id: string; name: string }): string {
  return sp.id === 'default' && sp.name === 'Startseite' ? t('Startseite') : sp.name;
}

const spacesNow = () => settingsNow().home.spaces;
const save = (spaces: HomeSpace[], extra: { activeSpaceId?: string } = {}) => updateSettings({ home: { spaces: spaces as any, ...extra } });

/** An id from the name: `Studium` → `studium`, `studium-2` when taken. */
export function newSpaceId(name: string, taken: Iterable<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'space';
  const used = new Set(taken);
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** A new space with one vault group; its title stays empty, so the group says "Vaults" (2.34, not the space's name). */
export function makeSpace(fields: Pick<HomeSpace, 'name' | 'icon' | 'searchScope' | 'aiFolderId'>, taken: Iterable<string>): HomeSpace {
  return {
    id: newSpaceId(fields.name, taken),
    name: fields.name.trim(),
    icon: fields.icon,
    accent: '',
    theme: 'inherit',
    layout: { density: 'normal', maxWidth: 'normal', cornerRadius: null, showSearch: true, hideWidgetsOnSearch: true, replaceWidgetsWithSearch: false, showVaultsHeader: true },
    rotation: { all: false, interval: 12 },
    searchScope: fields.searchScope,
    aiFolderId: fields.aiFolderId,
    widgets: [
      {
        id: `vaults_${Date.now().toString(36)}`,
        type: 'vaults',
        enabled: true,
        size: 'large',
        stackWithPrev: false,
        groupWithPrev: false,
        config: { title: '', scope: 'all', groupIds: [], vaultIds: [], layout: 'grid', sort: 'manual', showHeader: true, excludeCourses: true, collapsed: false },
      },
    ],
  };
}

export function createSpace(fields: Pick<HomeSpace, 'name' | 'icon' | 'searchScope' | 'aiFolderId'>): void {
  const spaces = spacesNow();
  if (spaces.length >= MAX_SPACES) {
    toast(t('Maximal 20 Spaces möglich'), 'error');
    return;
  }
  const created = makeSpace(fields, spaces.map((s) => s.id));
  save([...spaces, created], { activeSpaceId: created.id });
  openSpace(created.id);
}

export function updateSpace(id: string, patch: Partial<Pick<HomeSpace, 'name' | 'icon' | 'searchScope' | 'aiFolderId'>>): void {
  save(spacesNow().map((s) => (s.id === id ? { ...s, ...patch, name: (patch.name ?? s.name).trim() || s.name } : s)));
}

/** The start page stays; a deleted space that is open, active or the start/home target gives way to it. */
export function deleteSpace(id: string): void {
  if (id === 'default') return;
  const { home, navigation } = settingsNow();
  save(
    home.spaces.filter((s) => s.id !== id),
    home.activeSpaceId === id ? { activeSpaceId: 'default' } : {},
  );
  const gone = (n: { kind: string; spaceId?: string }) => n.kind === 'space' && n.spaceId === id;
  if (gone(navigation.startTarget) || gone(navigation.homeTarget))
    updateSettings({ navigation: { ...(gone(navigation.startTarget) ? { startTarget: { kind: 'home' } } : {}), ...(gone(navigation.homeTarget) ? { homeTarget: { kind: 'home' } } : {}) } as any });
  const route = parseRoute(location.hash);
  if (route.name === 'home' && route.spaceId === id) navigate({ name: 'home', spaceId: null }, true);
}

/** The space on screen (the start page's route; an unknown id shows the first, like the overview). */
export function useCurrentSpace(): HomeSpace | undefined {
  const route = useRoute();
  const spaces = useSettings((s) => s.settings.home.spaces);
  if (route.name !== 'home') return undefined;
  return spaces.find((s) => s.id === (route.spaceId || 'default')) ?? spaces[0];
}

/** Asks before deleting (the same question from the tab's menu and the dialog). */
export async function confirmDeleteSpace(sp: HomeSpace): Promise<boolean> {
  if (!(await confirm({ title: t('Space löschen?'), message: t('„{name}“ wird entfernt. Vaults und Notizen bleiben erhalten.', { name: sp.name }), okLabel: t('Löschen'), danger: true }))) return false;
  deleteSpace(sp.id);
  return true;
}

export function moveSpace(from: number, to: number): void {
  const list = [...spacesNow()];
  if (from === to || !list[from] || to < 0 || to >= list.length) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  save(list);
}
