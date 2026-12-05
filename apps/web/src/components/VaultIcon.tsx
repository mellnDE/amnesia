import {
  Archive,
  Book,
  BookOpen,
  Briefcase,
  Building2,
  Calendar,
  Camera,
  Code2,
  Dumbbell,
  Film,
  FlaskConical,
  Folder,
  Gamepad2,
  Globe,
  GraduationCap,
  Heart,
  House,
  LayoutGrid,
  Leaf,
  Library,
  Lightbulb,
  Lock,
  Map as MapIcon,
  Music,
  NotebookPen,
  Palette,
  PiggyBank,
  Plane,
  Shield,
  Star,
  SquareTerminal,
  Users,
  Utensils,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { VaultIconId } from '@vault/shared';

import { t } from '@vault/shared';

/** Quick-pick icons (bundled; ids from 1.1.1 stay valid). Everything else comes from the lazy full set. */
export const VAULT_ICON_COMPONENTS: Record<string, { icon: LucideIcon; label: string }> = {
  'book-open': { icon: BookOpen, get label() {
    return t('Notizbuch');
  } },
  notebook: { icon: NotebookPen, get label() {
    return t('Notizblock');
  } },
  book: { icon: Book, get label() {
    return t('Buch');
  } },
  library: { icon: Library, get label() {
    return t('Bibliothek');
  } },
  'graduation-cap': { icon: GraduationCap, get label() {
    return t('Studium');
  } },
  briefcase: { icon: Briefcase, get label() {
    return t('Arbeit');
  } },
  building: { icon: Building2, get label() {
    return t('Firma');
  } },
  home: { icon: House, get label() {
    return t('Zuhause');
  } },
  heart: { icon: Heart, get label() {
    return t('Herz');
  } },
  star: { icon: Star, get label() {
    return t('Stern');
  } },
  folder: { icon: Folder, get label() {
    return t('Ordner');
  } },
  archive: { icon: Archive, get label() {
    return t('Archiv');
  } },
  code: { icon: Code2, get label() {
    return t('Code');
  } },
  terminal: { icon: SquareTerminal, get label() {
    return t('Terminal');
  } },
  flask: { icon: FlaskConical, get label() {
    return t('Forschung');
  } },
  lightbulb: { icon: Lightbulb, get label() {
    return t('Ideen');
  } },
  palette: { icon: Palette, get label() {
    return t('Kreativ');
  } },
  music: { icon: Music, get label() {
    return t('Musik');
  } },
  camera: { icon: Camera, get label() {
    return t('Fotos');
  } },
  film: { icon: Film, get label() {
    return t('Filme');
  } },
  gamepad: { icon: Gamepad2, get label() {
    return t('Spiele');
  } },
  plane: { icon: Plane, get label() {
    return t('Reisen');
  } },
  map: { icon: MapIcon, get label() {
    return t('Karte');
  } },
  globe: { icon: Globe, get label() {
    return t('Welt');
  } },
  wallet: { icon: Wallet, get label() {
    return t('Finanzen');
  } },
  'piggy-bank': { icon: PiggyBank, get label() {
    return t('Sparen');
  } },
  dumbbell: { icon: Dumbbell, get label() {
    return t('Sport');
  } },
  utensils: { icon: Utensils, get label() {
    return t('Rezepte');
  } },
  leaf: { icon: Leaf, get label() {
    return t('Natur');
  } },
  calendar: { icon: Calendar, get label() {
    return t('Kalender');
  } },
  users: { icon: Users, get label() {
    return t('Team');
  } },
  shield: { icon: Shield, get label() {
    return t('Sicherheit');
  } },
  lock: { icon: Lock, get label() {
    return t('Privat');
  } },
  'layout-grid': { icon: LayoutGrid, get label() {
    return t('Space');
  } },
};

/** Icons shown directly in the vault settings; the rest is in the icon picker. */
export const QUICK_ICONS = ['book-open', 'notebook', 'briefcase', 'graduation-cap', 'home', 'heart', 'code', 'plane', 'wallet', 'utensils', 'users'];

export interface IconEntry {
  id: string;
  icon: LucideIcon;
}

let fullSet: Promise<Map<string, LucideIcon>> | null = null;
let fullSetLoaded: Map<string, LucideIcon> | null = null;
let aliases: Map<string, LucideIcon> | null = null;

/** All lucide icons (kebab-case id → component), loaded on demand as a separate chunk. */
export function loadAllIcons(): Promise<Map<string, LucideIcon>> {
  fullSet ??= import('./all-icons').then((m) => {
    fullSetLoaded = m.ALL_ICONS;
    aliases = m.ICON_ALIASES;
    return m.ALL_ICONS;
  });
  return fullSet;
}

function resolveSync(id: string | null | undefined, fallback: LucideIcon = BookOpen): LucideIcon | null | undefined {
  if (!id) return fallback;
  if (VAULT_ICON_COMPONENTS[id]) return VAULT_ICON_COMPONENTS[id].icon;
  if (fullSetLoaded) return fullSetLoaded.get(id) ?? aliases?.get(id) ?? fallback;
  return undefined; // not loaded yet
}

/**
 * Component of any icon id (loads the full set on demand); null while it is loading. Without an id: null, or
 * `fallback` when one is given (also for an unknown id; else the notebook).
 */
export function useIconComponent(id: string | null | undefined, fallback?: LucideIcon): LucideIcon | null {
  const [, setLoaded] = useState(0);
  const Icon = id ? resolveSync(id, fallback) : (fallback ?? null);
  useEffect(() => {
    if (Icon !== undefined) return;
    let alive = true;
    void loadAllIcons().then(() => alive && setLoaded((n) => n + 1));
    return () => {
      alive = false;
    };
  }, [Icon]);
  return Icon ?? null;
}

/** Icon in front of a vault name; falls back to the default notebook. */
export function VaultIcon({ id, size = 16, className }: { id: VaultIconId | null | undefined; size?: number; className?: string }) {
  const [, setLoaded] = useState(0);
  const Icon = resolveSync(id);
  useEffect(() => {
    if (Icon !== undefined) return;
    let alive = true;
    void loadAllIcons().then(() => alive && setLoaded((n) => n + 1));
    return () => {
      alive = false;
    };
  }, [Icon]);
  if (!Icon) return <span className={className} style={{ display: 'inline-block', width: size, height: size, flex: 'none' }} aria-hidden="true" />;
  return <Icon size={size} className={className} aria-hidden="true" />;
}
