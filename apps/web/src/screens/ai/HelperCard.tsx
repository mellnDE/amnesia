import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Brain, Eye, EyeOff, Layers } from 'lucide-react';
import { ModelBadge } from './ModelSource';
import { AI_PROVIDER_LABELS, locale, planlessName, t, type AiHelperColor, type AiHelperDTO, type AiModelInfo } from '@vault/shared';
import { useSettings } from '../../lib/settings';
import { useApp } from '../../lib/store';
import { CLOSE_DELAY, LONG_PRESS_MS, OPEN_DELAY } from '../../workspace/page-preview';
import { useAi } from './store';
import { useAiHelpers } from './helpers';
import { HelperIcon, helperTone } from './HelperIcon';

/**
 * The card of a helper (2.32, F-18): name, icon, model and provider, what the model can (pictures, thinking, context
 * window), strengths and own instructions. On a helper's name in a question, its step and next to the @ menu; full,
 * compact or off in Einstellungen › Helfer.
 */

/** What a past step knows of its helper (the helper may be gone or renamed since). */
export interface HelperSnapshot {
  name: string;
  model?: string | null;
  icon?: string | null;
  color?: AiHelperColor | null;
}

/** Short provider names (the admin's labels carry explanations in brackets). */
const providerName = (p: AiModelInfo['provider']) => t(AI_PROVIDER_LABELS[p]).replace(/\s*\(.*\)\s*$/, '');

/** "128k", "1 Mio." */
export function contextText(tokens: number): string {
  if (tokens >= 1_000_000) return t('{n} Mio.', { n: (Math.round(tokens / 100_000) / 10).toLocaleString(locale()) });
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

export function HelperCardBody({ name, snapshot, helper: given }: { name: string; snapshot?: HelperSnapshot; helper?: AiHelperDTO }) {
  const mode = useSettings((s) => s.settings.ai.helperCard ?? 'full');
  const found = useAiHelpers((st) => st.helpers.find((x) => x.name.toLocaleLowerCase() === name.toLocaleLowerCase()));
  const helper = given ?? found;
  const models = useAi((s) => s.config?.models);
  const model = helper ? models?.find((m) => m.id === helper.modelId) : undefined;
  const icon = helper?.icon ?? snapshot?.icon ?? null;
  const color = helper?.color ?? snapshot?.color ?? null;
  // A card of an old answer may carry the name from before 2.35 (ending in "(Abo)").
  const modelName = helper?.modelName ?? (snapshot?.model ? planlessName(snapshot.model) : null);
  const full = mode === 'full';
  return (
    <div className={`ai-helper-card ${helperTone(color)}`}>
      <div className="ai-hc-head">
        <span className="ai-hc-icon">
          <HelperIcon icon={icon} size={16} />
        </span>
        <div className="ai-hc-title">
          <div className="ai-hc-name">{helper?.name ?? snapshot?.name ?? name}</div>
          <div className="ai-hc-model">
            <ModelBadge source={model?.source} size={13} />
            {[modelName ?? t('Modell gelöscht'), model && providerName(model.provider)].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
      {full && helper && (model || helper.contextWindow) && (
        <div className="ai-hc-tags">
          {model && (model.vision ? <Tag icon={<Eye size={12} />}>{t('Sieht Bilder')}</Tag> : <Tag icon={<EyeOff size={12} />} off>{t('Sieht keine Bilder')}</Tag>)}
          {model && (model.thinking || model.efforts.length > 0) && <Tag icon={<Brain size={12} />}>{t('Denkt')}</Tag>}
          {helper.contextWindow ? <Tag icon={<Layers size={12} />}>{t('Kontext {n}', { n: contextText(helper.contextWindow) })}</Tag> : null}
        </div>
      )}
      {helper ? (
        <>
          <div className="ai-hc-label">{t('Stärken')}</div>
          <p className="ai-hc-text">{helper.description}</p>
          {full && helper.instructions.trim() && (
            <>
              <div className="ai-hc-label">{t('Eigene Anweisung')}</div>
              <p className="ai-hc-text ai-hc-instr">{helper.instructions.trim()}</p>
            </>
          )}
          {!helper.usable && (
            <div className="ai-hc-warn">
              <AlertTriangle size={12} /> {t('Nicht verfügbar: Sein Modell steht dir nicht (mehr) zur Verfügung.')}
            </div>
          )}
          <div className="ai-hc-foot">
            <span>{full && !helper.instructions.trim() ? t('Keine eigene Anweisung') : ''}</span>
            <button type="button" className="link-btn" onClick={() => useApp.getState().openSettings('ai-helpers')}>
              {t('Bearbeiten')}
            </button>
          </div>
        </>
      ) : (
        <div className="ai-hc-foot">
          <span>{t('Diesen Helfer gibt es nicht mehr.')}</span>
        </div>
      )}
    </div>
  );
}

function Tag({ icon, off, children }: { icon: ReactNode; off?: boolean; children: ReactNode }) {
  return (
    <span className={`ai-hc-tag${off ? ' is-off' : ''}`}>
      {icon}
      {children}
    </span>
  );
}

/** Where the card goes: below the name, above when there is no room; inside the window. */
function place(anchor: DOMRect, card: { w: number; h: number }): { left: number; top: number } {
  const gap = 6;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const below = anchor.bottom + gap + card.h <= vh - 8 || anchor.top - gap - card.h < 8;
  const top = below ? Math.min(anchor.bottom + gap, vh - card.h - 8) : anchor.top - gap - card.h;
  const left = Math.max(8, Math.min(anchor.left, vw - card.w - 8));
  return { left, top: Math.max(8, top) };
}

/**
 * A helper's name that shows its card: after a short hover (like the page preview), on keyboard focus, or with a long
 * press on touch screens. The card stays while the pointer is on it.
 */
export function HelperHover({ name, snapshot, children, className, focusable = true }: { name: string; snapshot?: HelperSnapshot; children: ReactNode; className?: string; focusable?: boolean }) {
  const mode = useSettings((s) => s.settings.ai.helperCard ?? 'full');
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (fn: () => void, ms: number) => {
    clear();
    timer.current = setTimeout(fn, ms);
  };
  useEffect(() => clear, []);
  useLayoutEffect(() => {
    if (!open || !anchor.current || !card.current) return;
    setPos(place(anchor.current.getBoundingClientRect(), { w: card.current.offsetWidth, h: card.current.offsetHeight }));
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const away = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!anchor.current?.contains(el) && !card.current?.contains(el)) close();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', close, true);
    document.addEventListener('pointerdown', away, true);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('scroll', close, true);
      document.removeEventListener('pointerdown', away, true);
    };
  }, [open]);
  if (mode === 'off') return <span className={className}>{children}</span>;
  const show = () => {
    setPos(null);
    setOpen(true);
  };
  return (
    <>
      <span
        ref={anchor}
        className={`ai-hc-anchor${className ? ` ${className}` : ''}`}
        // Inside a button (a step's head) it takes no focus of its own.
        tabIndex={focusable ? 0 : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerEnter={(e) => e.pointerType !== 'touch' && later(show, OPEN_DELAY)}
        onPointerLeave={() => later(() => setOpen(false), CLOSE_DELAY)}
        onFocus={() => later(show, 0)}
        onBlur={(e) => !card.current?.contains(e.relatedTarget as Node) && later(() => setOpen(false), CLOSE_DELAY)}
        onPointerDown={(e) => e.pointerType === 'touch' && later(show, LONG_PRESS_MS)}
        onPointerUp={(e) => e.pointerType === 'touch' && !open && clear()}
        onClick={(e) => {
          // Inside a step's button: the card, not the fold.
          if (open) e.stopPropagation();
        }}
      >
        {children}
      </span>
      {open &&
        createPortal(
          <div
            ref={card}
            className="ai-hc-pop"
            role="dialog"
            aria-label={t('Helfer {name}', { name })}
            style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
            onMouseEnter={clear}
            onMouseLeave={() => later(() => setOpen(false), CLOSE_DELAY)}
          >
            <HelperCardBody name={name} snapshot={snapshot} />
          </div>,
          document.body,
        )}
    </>
  );
}
