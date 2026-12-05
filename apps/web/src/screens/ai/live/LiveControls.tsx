import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { t } from '@vault/shared';
import { usePopover } from '../../../lib/use-popover';
import { focusables, trapTarget } from '../../../lib/a11y';
import { SegmentedSetting, SelectSetting, ToggleSetting } from '../../../components/settings-ui';
import { updateSettings } from '../../../lib/settings';
import { useAi } from '../store';
import { ToolList } from '../McpControl';
import { setLiveModels, setLivePause, setLiveThink, toggleLivePanel, useLive } from './live-client';

/**
 * What can be changed in a conversation (beta.4): the thorough and the fast model, thinking, the tools. The
 * admin's and the user's settings are the defaults; a change here holds for this conversation from the next
 * question on. Same rows, words and controls as Einstellungen → Ask AI → Live-Modus (2.18.1, L-50/L-58).
 */
export function LiveModels() {
  const models = useLive((s) => s.models);
  const think = useLive((s) => s.think);
  const pause = useLive((s) => s.pause);
  const all = useAi((s) => s.config?.models ?? []);
  const thinking = useAi((s) => s.config?.live?.thinking);
  const chat = all.filter((m) => m.kind !== 'image');
  const main = chat.find((m) => m.id === models?.main.id);
  return (
    <div className="live-settings">
      <SelectSetting
        name={t('Ausführliches Modell')}
        desc={t('Schwere Fragen und Aufträge mit mehreren Schritten.')}
        value={models?.main.id ?? ''}
        options={chat.map((m) => [m.id, m.name] as [string, string])}
        onChange={(modelId) => setLiveModels({ modelId })}
      />
      <SelectSetting
        name={t('Schnelles Modell')}
        desc={t('Antwortet auf einfache Fragen sofort.')}
        value={models?.router?.id ?? ''}
        options={[['', t('Aus')], ...chat.filter((m) => m.id !== models?.main.id).map((m) => [m.id, m.name] as [string, string])]}
        onChange={(routerModelId) => setLiveModels({ routerModelId })}
      />
      {models?.router && (
        <ToggleSetting
          name={t('Schnelles Modell nutzt Werkzeuge')}
          desc={t('Kurz im Netz nachschauen, eine Notiz lesen oder anlegen. Aufträge mit mehreren Schritten übernimmt das ausführliche Modell.')}
          checked={models.fastTools}
          onChange={(fastTools) => setLiveModels({ fastTools })}
        />
      )}
      <SegmentedSetting
        name={t('Wartezeit nach dem Sprechen')}
        value={pause}
        options={[
          { value: 'short', label: t('Kurz') },
          { value: 'normal', label: t('Normal') },
          { value: 'long', label: t('Lang') },
        ]}
        // Also the personal setting (R-7): the next conversation starts with it instead of silently going back.
        onChange={(p) => {
          setLivePause(p);
          updateSettings({ ai: { liveEndPause: p } });
        }}
      />
      {main?.thinking && (
        <SegmentedSetting
          name={t('Nachdenken')}
          desc={t('Kostet Sekunden vor dem ersten Wort; das schnelle Modell denkt nie nach.')}
          value={think === null ? 'default' : think ? 'on' : 'off'}
          options={[
            // What "Standard" means here: the admin's thinking in conversations (R-10).
            { value: 'default', label: thinking ? t('Standard ({name})', { name: thinking === 'off' ? t('Aus') : thinking === 'auto' ? t('Bei Schwerem') : t('Wie in der Eingabe') }) : t('Standard') },
            { value: 'on', label: t('An') },
            { value: 'off', label: t('Aus') },
          ]}
          onChange={(v) => setLiveThink(v === 'default' ? null : v === 'on')}
        />
      )}
    </div>
  );
}

export function LiveTools() {
  return (
    <div className="live-tools">
      <ToolList head={t('Werkzeuge im Gespräch')} />
    </div>
  );
}

/**
 * A sheet of the live mode as a modal dialog (2.18.1, L-58): a click outside (not on the bar) and Escape close it,
 * focus moves in on open (the first control, or the close button with `focusClose`), Tab stays inside, and on close
 * focus returns to the bar button that opens it (`data-live-sheet`).
 */
export function useLiveSheet(box: RefObject<HTMLElement | null>, sheet: 'settings' | 'details', onClose: () => void, focusClose = false) {
  // The buttons of the bar toggle the sheets themselves.
  usePopover(box, true, onClose, { ignore: '.live-bar' });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const opener = el.closest('.live-overlay')?.querySelector<HTMLElement>(`[data-live-sheet="${sheet}"]`) ?? null;
    if (!el.contains(document.activeElement)) {
      const list = focusables(el);
      const close = el.querySelector<HTMLElement>('.live-sheet-close');
      const first = focusClose ? close : (list.find((x) => !x.closest('.live-sheet-title')) ?? close);
      (first ?? el).focus({ preventScroll: true });
    }
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      // A dialog of the app above the conversation keeps its own trap.
      if (document.querySelector('.modal-backdrop')) return;
      const list = focusables(el);
      if (!list.length) {
        e.preventDefault();
        el.focus();
        return;
      }
      const target = trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
      if (target === null) return;
      e.preventDefault();
      list[target].focus();
    };
    document.addEventListener('keydown', onTab);
    return () => {
      document.removeEventListener('keydown', onTab);
      // Back to the bar button, unless the user moved on (clicked into the note, opened the other sheet …).
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || el.contains(now) || !now.isConnected)) opener.focus({ preventScroll: true });
    };
    // Only on open/close: the content changes while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** The head of a sheet: its title (names the dialog) and a close button. */
export function LiveSheetHead({ id, title, closeLabel, onClose }: { id: string; title: string; closeLabel: string; onClose: () => void }) {
  return (
    <div className="live-sheet-title">
      <h2 id={id}>{title}</h2>
      <button type="button" className="icon-btn live-sheet-close" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
        <X size={16} />
      </button>
    </div>
  );
}

/** The settings sheet from below (like the details), a modal dialog named by its title. */
export function LivePanel({ children, title }: { title: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => toggleLivePanel(null);
  useLiveSheet(box, 'settings', close);
  return (
    <div ref={box} className="live-sheet" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
      <LiveSheetHead id={id} title={title} closeLabel={t('Schließen')} onClose={close} />
      {children}
    </div>
  );
}
