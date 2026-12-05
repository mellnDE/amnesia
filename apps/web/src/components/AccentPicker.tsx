import { t } from '@vault/shared';
import { themeAccent, useSettings } from '../lib/settings';

/** Preset accent colours; '' = the theme's own violet. */
export const ACCENTS: [string, string][] = [
  ['', 'Standard (Violett)'],
  ['#2563EB', 'Blau'],
  ['#0891B2', 'Türkis'],
  ['#16A34A', 'Grün'],
  ['#CA8A04', 'Gold'],
  ['#EA580C', 'Orange'],
  ['#DC2626', 'Rot'],
  ['#DB2777', 'Pink'],
  ['#64748B', 'Schiefer'],
];

/** Swatches plus a free colour field (personal accent in the settings, server colour in the administration). */
export function AccentPicker({ value, onChange, defaultLabel }: { value: string; onChange: (accent: string) => void; defaultLabel?: string }) {
  // Natur and Classic bring their own default colour: the first swatch shows it (not for the server colour, Admin).
  const theme = useSettings((s) => s.settings.appearance.appTheme);
  const own = defaultLabel ? '' : themeAccent(theme);
  return (
    <div className="accent-swatches">
      {ACCENTS.map(([c, name]) => ({ c, label: c ? t(name) : t(defaultLabel ?? (own ? 'Standard' : name)) })).map(({ c, label }) => (
        <button
          key={c || 'default'}
          type="button"
          className={`accent-swatch ${value.toLowerCase() === c.toLowerCase() ? 'active' : ''}`}
          style={{ background: c || own || '#7c3aed' }}
          title={label}
          aria-label={t('Akzentfarbe {label}', { label })}
          aria-pressed={value.toLowerCase() === c.toLowerCase()}
          onClick={() => onChange(c)}
        />
      ))}
      <input type="color" aria-label={t('Eigene Akzentfarbe')} title={t('Eigene Farbe')} value={value || own || '#7c3aed'} onChange={(e) => onChange(e.target.value.toUpperCase())} />
    </div>
  );
}
