import { ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '@vault/shared';
import { useHotkeyLabel, withHotkey } from '../lib/hotkeys';
import { useWorkspace } from './store';

/** Back/forward in the active tab's history (2.18.2, Q-26), at the start of the view header like Obsidian. */
export function NavButtons() {
  const canBack = useWorkspace((s) => !!s.tabs[s.active]?.back?.length);
  const canForward = useWorkspace((s) => !!s.tabs[s.active]?.forward?.length);
  const goBack = useWorkspace((s) => s.goBack);
  const goForward = useWorkspace((s) => s.goForward);
  const backKey = useHotkeyLabel('nav.back');
  const forwardKey = useHotkeyLabel('nav.forward');
  return (
    <span className="view-nav">
      <button className="icon-btn" disabled={!canBack} onClick={() => goBack()} title={withHotkey(t('Zurück'), backKey)} aria-label={t('Zurück')}>
        <ChevronLeft size={16} />
      </button>
      <button className="icon-btn" disabled={!canForward} onClick={() => goForward()} title={withHotkey(t('Vor'), forwardKey)} aria-label={t('Vor')}>
        <ChevronRight size={16} />
      </button>
    </span>
  );
}
