import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Bell, BellOff, CalendarClock, CheckCheck, Flame, GraduationCap, HardDrive, KeyRound, MessageSquare, PauseCircle, Puzzle, Settings, Share2, Shield, Target, Trash2, Users, X } from 'lucide-react';
import { t, type NotificationDTO, type NotificationKind } from '@vault/shared';
import { usePopover } from '../lib/use-popover';
import { useSettings } from '../lib/settings';
import { useApp } from '../lib/store';
import {
  closePopup,
  deleteNotification,
  loadMoreNotifications,
  markNotificationsRead,
  notifyBody,
  notifyTitle,
  openNotification,
  startNotifications,
  stopNotifications,
  useNotifications,
} from '../lib/notifications';

/** Symbol per kind (the list and the popups). */
const ICONS: Record<NotificationKind, ReactNode> = {
  streak: <Flame size={16} />,
  'schedule.failed': <AlertTriangle size={16} />,
  'schedule.done': <CalendarClock size={16} />,
  'schedule.paused': <PauseCircle size={16} />,
  'vault.member': <Users size={16} />,
  'chat.done': <MessageSquare size={16} />,
  goal: <Target size={16} />,
  share: <Share2 size={16} />,
  quota: <HardDrive size={16} />,
  course: <GraduationCap size={16} />,
  'mcp.auth': <KeyRound size={16} />,
  admin: <Shield size={16} />,
  module: <Puzzle size={16} />,
};
const WARN: NotificationKind[] = ['schedule.failed', 'quota', 'mcp.auth', 'admin'];

/** "vor 5 Min." – short relative time. */
export function notifyAgo(iso: string, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (s < 60) return t('gerade eben');
  const m = Math.round(s / 60);
  if (m < 60) return t('vor {n} Min.', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('vor {n} Std.', { n: h });
  const d = Math.round(h / 24);
  return d === 1 ? t('gestern') : t('vor {n} Tagen', { n: d });
}

/** Mounted while someone is signed in: the live channel of this user (another user: emptied and anew). */
export function NotifyHost({ userId }: { userId: string }) {
  useEffect(() => {
    startNotifications(userId);
    return () => stopNotifications();
  }, [userId]);
  return <NotifyPopups />;
}

/** The bell with its count and list (in every page's header). */
export function NotificationBell({ className = '', buttonClass = 'icon-btn', icon }: { className?: string; buttonClass?: string; icon?: ReactNode }) {
  const unread = useNotifications((s) => s.unread);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  usePopover(box, open, () => setOpen(false));
  const label = unread ? t('Benachrichtigungen – {n} ungelesen', { n: unread }) : t('Benachrichtigungen');
  return (
    <div className={`notify-bell ${className}`} ref={box}>
      <button className={`${buttonClass} tb-count-host ${open ? 'active' : ''}`} onClick={() => setOpen(!open)} title={label} aria-label={label} aria-expanded={open} aria-haspopup="dialog">
        {icon ?? <Bell size={17} />}
        {unread > 0 && <span className="tb-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && <NotifyList onClose={() => setOpen(false)} />}
    </div>
  );
}

function NotifyList({ onClose }: { onClose: () => void }) {
  const { list, unread, more, loaded } = useNotifications();
  const openSettings = useApp((s) => s.openSettings);
  return (
    <div className="notify-panel" role="dialog" aria-label={t('Benachrichtigungen')}>
      <div className="notify-panel-head">
        <strong>{t('Benachrichtigungen')}</strong>
        <div className="spacer" />
        <button className="btn ghost small" disabled={!unread} onClick={() => void markNotificationsRead('all')}>
          <CheckCheck size={14} /> {t('Alle gelesen')}
        </button>
        <button
          className="icon-btn"
          title={t('Einstellungen für Benachrichtigungen')}
          aria-label={t('Einstellungen für Benachrichtigungen')}
          onClick={() => {
            onClose();
            openSettings('notifications');
          }}
        >
          <Settings size={15} />
        </button>
      </div>
      <div className="notify-panel-list">
        {loaded && !list.length && (
          <div className="notify-empty">
            <BellOff size={22} />
            <span>{t('Keine Benachrichtigungen')}</span>
          </div>
        )}
        {!loaded && <div className="notify-empty">{t('Wird geladen …')}</div>}
        {list.map((n) => (
          <NotifyRow
            key={n.id}
            n={n}
            onOpen={() => {
              openNotification(n);
              if (n.link) onClose();
            }}
          />
        ))}
        {more && (
          <button className="btn ghost small notify-more" onClick={() => void loadMoreNotifications()}>
            {t('Ältere laden')}
          </button>
        )}
      </div>
    </div>
  );
}

function NotifyRow({ n, onOpen }: { n: NotificationDTO; onOpen: () => void }) {
  const body = notifyBody(n);
  return (
    <div className={`notify-row ${n.readAt ? '' : 'unread'} ${WARN.includes(n.kind) ? 'warn' : ''}`} data-kind={n.kind}>
      <button className="notify-row-main" onClick={onOpen}>
        <span className="notify-icon">{ICONS[n.kind] ?? <Bell size={16} />}</span>
        <span className="notify-text">
          <span className="notify-title">{notifyTitle(n)}</span>
          {body && <span className="notify-body">{body}</span>}
          <span className="notify-time">{notifyAgo(n.createdAt)}</span>
        </span>
        {!n.readAt && <span className="notify-dot" aria-label={t('ungelesen')} />}
      </button>
      <button className="icon-btn notify-del" title={t('Entfernen')} aria-label={t('Entfernen')} onClick={() => void deleteNotification(n.id)}>
        <Trash2 size={14} />
      </button>
    </div>
  );
}

/** The popups at the top right: their bar runs down, hovering holds it; at most three. */
export function NotifyPopups() {
  const popups = useNotifications((s) => s.popups);
  const seconds = useSettings((s) => s.settings.notifications.duration);
  if (!popups.length) return null;
  return (
    <div className="notify-popups" aria-live="polite">
      {popups.map(({ id, n }) => (
        <div key={id} className={`notify-popup ${WARN.includes(n.kind) ? 'warn' : ''}`} role="status" data-kind={n.kind}>
          <button className="notify-popup-main" onClick={() => openNotification(n)}>
            <span className="notify-icon">{ICONS[n.kind] ?? <Bell size={16} />}</span>
            <span className="notify-text">
              <span className="notify-title">{notifyTitle(n)}</span>
              {notifyBody(n) && <span className="notify-body">{notifyBody(n)}</span>}
            </span>
          </button>
          <button className="icon-btn notify-popup-close" onClick={() => closePopup(id)} title={t('Meldung schließen')} aria-label={t('Meldung schließen')}>
            <X size={14} />
          </button>
          <span className="notify-popup-bar" style={{ animationDuration: `${seconds * 1000}ms` }} onAnimationEnd={() => closePopup(id, false)} />
        </div>
      ))}
    </div>
  );
}
