import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { resolveVaultSettings, t, type VaultDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { AssetUrls } from '../../lib/assets';
import { navigate } from '../../lib/router';
import type { VaultSync } from '../../lib/sync';
import { EmptyState, Modal } from '../../components/ui';
import { createWorkspaceStore, WorkspaceContext, type WorkspaceStore } from '../../workspace/store';
import { DeletedFilesDialog, VaultSettings, type SettingsTab } from '../../workspace/Modals';

/** Minimal offline sync stub so workspace settings tabs work without an active CRDT session. */
function createStubSync(vaultId: string): VaultSync {
  return {
    vaultId,
    status: 'offline',
    treeSynced: true,
    subscribe: () => () => {},
    onAccessChange: () => () => {},
    onProtectionsChanged: () => () => {},
    onRefused: () => () => {},
    announceProtections: () => {},
    restoreCopies: () => {},
    dropCopies: async () => {},
    retryRefused: () => {},
    setActiveFile: () => {},
    tree: () => [],
    fileOrder: () => ({}),
    tableWidths: () => ({}),
    vaultSettings: () => resolveVaultSettings({}),
    vaultSnippets: () => [],
    typesVersion: () => 0,
    presence: () => [],
    liveText: () => null,
    rescueText: () => null,
    destroy: () => {},
  } as unknown as VaultSync;
}

/**
 * Full VaultSettings dialog hosted outside an open Workspace (e.g. from the Start Page context menu).
 * Loads vault metadata, settings, protections, tree and order via REST and bridges changes back.
 */
export function StandaloneVaultSettings({
  vaultId,
  initialTab = 'general',
  onClose,
  onVaultChanged,
  onVaultRemoved,
  onReload,
}: {
  vaultId: string | null;
  initialTab?: SettingsTab;
  onClose: () => void;
  onVaultChanged: (vault: VaultDTO) => void;
  onVaultRemoved: (vaultId: string) => void;
  onReload?: () => void;
}) {
  const [store, setStore] = useState<WorkspaceStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [lastTab, setLastTab] = useState<SettingsTab>(initialTab);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onVaultChangedRef = useRef(onVaultChanged);
  onVaultChangedRef.current = onVaultChanged;
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;

  useEffect(() => {
    setLastTab(initialTab);
  }, [vaultId, initialTab]);

  useEffect(() => {
    if (!vaultId) {
      setStore(null);
      setError(null);
      return;
    }
    let cancelled = false;
    let unsub: (() => void) | null = null;
    let assets: AssetUrls | null = null;
    setStore(null);
    setError(null);

    (async () => {
      try {
        const [vaultRes, vaultSettings, protections, tree, fileOrder] = await Promise.all([
          api.vault(vaultId),
          api.vaultSettings(vaultId).catch(() => resolveVaultSettings({})),
          api.protections(vaultId).catch(() => null),
          api.tree(vaultId).catch(() => []),
          api.fileOrder(vaultId).catch(() => ({})),
        ]);
        if (cancelled) return;
        const sync = createStubSync(vaultId);
        assets = new AssetUrls(vaultId);
        const s = createWorkspaceStore({
          vault: vaultRes.vault,
          perms: vaultRes.permissions,
          sync,
          assets,
          course: true,
        });
        s.getState().setTree(tree);
        s.getState().setOrder(fileOrder);
        s.getState().setVaultConfig(vaultSettings, 0);
        if (protections) s.getState().setProtections(protections);
        s.getState().setModal('settings', initialTab);
        // Opening a restored file from DeletedFilesDialog navigates directly into the vault.
        s.setState({
          openFile: (path) => {
            onCloseRef.current();
            navigate({ name: 'vault', vaultId, path });
          },
          setLeft: () => {},
        });

        let prevVault = s.getState().vault;
        let prevCourse = s.getState().vaultSettings.course.enabled;
        unsub = s.subscribe((state) => {
          if (state.vault !== prevVault || state.vaultSettings.course.enabled !== prevCourse) {
            prevVault = state.vault;
            prevCourse = state.vaultSettings.course.enabled;
            onVaultChangedRef.current({ ...state.vault, course: prevCourse });
          }
        });
        setStore(s);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      unsub?.();
      assets?.dispose();
    };
  }, [vaultId, attempt, initialTab]);

  if (!vaultId) return null;

  if (error) {
    return (
      <Modal
        title={t('Vault-Einstellungen')}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn" onClick={onClose}>
              {t('Schließen')}
            </button>
            <button type="button" className="btn primary" onClick={() => setAttempt((n) => n + 1)}>
              {t('Erneut versuchen')}
            </button>
          </>
        }
      >
        <div className="modal-body">
          <EmptyState compact icon={<AlertTriangle size={20} />} title={t('Vault nicht verfügbar')} hint={error} />
        </div>
      </Modal>
    );
  }

  if (!store) {
    return (
      <Modal
        title={t('Vault-Einstellungen')}
        onClose={onClose}
        footer={
          <button type="button" className="btn" onClick={onClose}>
            {t('Schließen')}
          </button>
        }
      >
        <div className="modal-body">
          <EmptyState compact icon={<Loader2 size={20} className="spin" />} title={t('Lädt …')} />
        </div>
      </Modal>
    );
  }

  return (
    <StandaloneModalBody
      store={store}
      vaultId={vaultId}
      tab={lastTab}
      onTabChange={setLastTab}
      onClose={onClose}
      onVaultRemoved={onVaultRemoved}
      onVaultTransferred={() => onReloadRef.current?.()}
    />
  );
}

function StandaloneModalBody({
  store,
  vaultId,
  tab,
  onTabChange,
  onClose,
  onVaultRemoved,
  onVaultTransferred,
}: {
  store: WorkspaceStore;
  vaultId: string;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  onVaultRemoved: (vaultId: string) => void;
  onVaultTransferred: () => void;
}) {
  const modal = useStore(store, (s) => s.modal);
  return (
    <WorkspaceContext.Provider value={store}>
      {modal === 'history' ? (
        <DeletedFilesDialog standalone onClose={() => store.getState().setModal('settings')} />
      ) : (
        <VaultSettings
          standalone
          initialTab={tab}
          onTabChange={onTabChange}
          onClose={onClose}
          onVaultRemoved={() => onVaultRemoved(vaultId)}
          onVaultTransferred={onVaultTransferred}
        />
      )}
    </WorkspaceContext.Provider>
  );
}
