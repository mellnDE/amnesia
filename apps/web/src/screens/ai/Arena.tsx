import { useContext } from 'react';
import { Columns2, Cpu, Trophy, X } from 'lucide-react';
import { t, type AiChatDTO, type AiMessageDTO } from '@vault/shared';
import { AssistantMessage, secondsText } from './Message';
import { WorkspaceContext } from '../../workspace/store';
import { compareModels, pickArena, setArenaModel } from './feedback-compare';
import { currentModel, useAi, type StreamInfo } from './store';

/**
 * Two answers to the same question side by side (2.19, K11, like Open WebUI's arena): each with its model, "Diese
 * nehmen" keeps one as the answer of the conversation (the other stays a variant), or both rated at once. Narrow
 * (phone, the vault's panel) the answers stand one below the other.
 */
export function ArenaPair({ chat, left, right, streams }: { chat: AiChatDTO; left: AiMessageDTO; right: AiMessageDTO; streams: Record<string, StreamInfo> }) {
  const running = left.status === 'streaming' || right.status === 'streaming';
  const failed = (m: AiMessageDTO) => m.status === 'error' || (!m.content.trim() && !m.attachments.length);
  return (
    <div className="ai-arena" role="group" aria-label={t('Vergleich: {a} und {b}', { a: left.modelName ?? '–', b: right.modelName ?? '–' })} data-arena={right.id}>
      <div className="ai-arena-grid">
        {[left, right].map((m) => (
          <section key={m.id} className="ai-arena-col" aria-label={m.modelName ?? t('Antwort')}>
            <div className="ai-arena-head">
              <Cpu size={13} aria-hidden="true" />
              <span>{m.modelName ?? '–'}</span>
            </div>
            <AssistantMessage chat={chat} message={m} stream={streams[m.id]} isLast={false} arena />
            <div className="ai-arena-foot">
              <button className="btn small" disabled={running || failed(m)} onClick={() => void pickArena(chat.id, m, 'this')}>
                <Trophy size={13} /> {t('Diese nehmen')}
              </button>
              {m.status !== 'streaming' && (
                <span className="faint ai-arena-meta">
                  {[m.durationMs != null && secondsText(m.durationMs), m.tokensOut != null && t('{n} Tokens', { n: m.tokensOut })].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
          </section>
        ))}
      </div>
      <div className="ai-arena-verdicts">
        <button className="btn small" disabled={running} onClick={() => void pickArena(chat.id, right, 'tie')}>
          {t('Beide gleich gut')}
        </button>
        <button className="btn small ghost" disabled={running} onClick={() => void pickArena(chat.id, right, 'bad')}>
          {t('Beide schlecht')}
        </button>
      </div>
    </div>
  );
}

/**
 * The input's comparison mode: which second model every question also goes to; ✕ ends it. Only in the AI mode, where
 * the model menu switches it (the vault's panel always asks one model).
 */
export function ArenaChip() {
  const panel = !!useContext(WorkspaceContext);
  const arena = useAi((s) => s.arenaModel);
  const name = useAi((s) => s.config?.models.find((m) => m.id === s.arenaModel)?.name);
  if (panel || !arena || !name) return null;
  return (
    <span className="ai-chip is-on ai-arena-chip" title={t('Jede Frage geht auch an {name}', { name })}>
      <Columns2 size={14} aria-hidden="true" />
      <span>{t('Vergleich mit {name}', { name })}</span>
      <button type="button" className="chip-x" aria-label={t('Vergleich beenden')} onClick={() => setArenaModel(null)}>
        <X size={12} />
      </button>
    </span>
  );
}

/** Entries of the model menu: compare the next questions with a second model (or end it). */
export function arenaMenuEntries() {
  const { config, arenaModel } = useAi.getState();
  const others = compareModels(config, currentModel());
  if (!others.length) return [];
  return [
    'separator' as const,
    {
      label: t('Mit zweitem Modell vergleichen'),
      icon: <Columns2 size={14} />,
      items: [
        ...others.map((m) => ({ label: m.name, checked: arenaModel === m.id, onClick: () => setArenaModel(arenaModel === m.id ? null : m.id) })),
        ...(arenaModel ? ['separator' as const, { label: t('Vergleich beenden'), onClick: () => setArenaModel(null) }] : []),
      ],
    },
  ];
}

/** "Mit anderem Modell vergleichen" at an answer: its models as a submenu (opened from the regenerate menu). */
export function compareEntry(message: AiMessageDTO, onPick: (modelId: string) => void) {
  const others = compareModels(useAi.getState().config, message.modelId);
  if (!others.length) return null;
  return { label: t('Mit anderem Modell vergleichen'), icon: <Columns2 size={14} />, items: others.map((m) => ({ label: m.name, onClick: () => onPick(m.id) })) };
}
