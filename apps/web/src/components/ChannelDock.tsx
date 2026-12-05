/**
 * 2.35 P4b, theme "channels": the bar at the bottom of the start page – a round settings button, the clock with the
 * date, a round mail button for the notifications (vorschau-kanal-theme.html; shape after the user's reference: the top
 * edge dips in the middle with an accent line, the time sits in the dip, the date below). Rendered only in that theme,
 * as the last child of the full-height page (it never covers the tiles). Ask AI stays in the area pill at the top.
 */
import { useEffect, useState } from 'react';
import { Mail, Settings } from 'lucide-react';
import { locale, t } from '@vault/shared';
import { useApp } from '../lib/store';
import { timeZone } from '../lib/time';
import { NotificationBell } from './Notifications';

/** Top edge: raised shoulders left and right, a wide dip in the middle (viewBox 1000 × 100, stretched). */
const DOCK_EDGE = 'M0 4 L190 4 C270 4 290 46 370 46 L630 46 C710 46 730 4 810 4 L1000 4';

export function ChannelDock() {
  const openSettings = useApp((s) => s.openSettings);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Tick on the minute boundary, then every minute.
    let id = 0;
    const first = window.setTimeout(() => {
      setNow(new Date());
      id = window.setInterval(() => setNow(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, []);
  return (
    <footer className="channel-dock" aria-label={t('Leiste')}>
      <svg className="channel-dock-shape" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="ch-dock-grad" x1="0" y1="0" x2="0" y2="1">
            <stop className="ch-top" offset="0" />
            <stop className="ch-bottom" offset="1" />
          </linearGradient>
        </defs>
        <path className="ch-fill" d={DOCK_EDGE + ' L1000 100 L0 100 Z'} />
        <path className="ch-line" d={DOCK_EDGE} />
      </svg>
      <button type="button" className="channel-round" onClick={() => openSettings()} title={t('Einstellungen')} aria-label={t('Einstellungen')}>
        <Settings size={18} />
      </button>
      <time className="channel-clock" dateTime={now.toISOString()}>
        <span className="channel-time">{now.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timeZone() })}</span>
        <span className="channel-date">{now.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: timeZone() })}</span>
      </time>
      <NotificationBell className="channel-bell" buttonClass="channel-round" icon={<Mail size={18} />} />
    </footer>
  );
}
