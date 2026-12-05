import { useCallback, useEffect, useState } from 'react';
import { Archive, ArrowLeft, Lock } from 'lucide-react';
import type { OverviewDTO, VaultDTO } from '@vault/shared';
import { ApiError } from '@vault/api-client';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { navigateHome } from '../../lib/navigation';
import { toastError, useApp } from '../../lib/store';
import { useSettings } from '../../lib/settings';
import { OverviewSearch, OverviewTitleActions, OverviewTopbar, SearchResults, useOverviewSearchKey, useVaultActions } from '../VaultListScreen';
import { ArchiveUnlock } from './ArchiveUnlock';
import { useResultNav } from '../../lib/result-nav';
import { VaultSection } from './sections';

import { t } from '@vault/shared';

/**
 * What the archive showed last time (this session): opened again, it shows that at once and refreshes it, instead of
 * "Lade …" that the list then replaces (the page jumped right after its transition).
 */
let lastShown: { user: string; overview: OverviewDTO; vaults: VaultDTO[] | null } | null = null;

/** Archived vaults (hidden from the overview), optionally protected by password or PIN. */
export function ArchiveScreen({ onLogout }: { onLogout: () => void }) {
  const userId = useApp((s) => s.user?.id ?? '');
  const cached = lastShown?.user === userId && lastShown.overview.archiveUnlocked ? lastShown : null;
  const [overview, setOverview] = useState<OverviewDTO | null>(cached?.overview ?? null);
  const [vaults, setVaults] = useState<VaultDTO[] | null>(cached?.vaults ?? null);
  useEffect(() => {
    if (overview) lastShown = { user: userId, overview, vaults };
  }, [userId, overview, vaults]);
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  // Arrow keys through the results (2.24, N-02), like on the start page.
  const nav = useResultNav(t('Suchergebnisse'), searching, query.trim());
  const [searchOpen, setSearchOpen] = useState(false);
  const [reloads, setReloads] = useState(0);
  const always = useSettings((s) => s.settings.overview.alwaysShowSearch);
  const [searchKeyed, setSearchKeyed] = useState(0);
  useOverviewSearchKey(() => {
    setSearchOpen(true);
    setSearchKeyed((n) => n + 1);
  });

  const load = useCallback(async () => {
    try {
      const o = await api.overview();
      setOverview(o);
      if (o.archiveUnlocked) setVaults(await api.vaults(true));
      setReloads((n) => n + 1);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'archive_locked')) toastError(e);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const actions = useVaultActions(vaults, setVaults, () => void load());

  return (
    <div className="page">
      <OverviewTopbar onLogout={onLogout} />
      <main className="page-body">
        {overview?.archiveUnlocked && (
          <OverviewSearch value={query} onChange={setQuery} open={searchOpen} focusSignal={searchKeyed} onOpenChange={setSearchOpen} always={always} placeholder={t('Archiv durchsuchen …')} label={t('Archiv durchsuchen')} nav={nav} />
        )}
        <div className="row wrap overview-toolbar">
          <button className="icon-btn" onClick={() => void navigateHome()} aria-label={t('Zurück zur Startseite')} title={t('Zurück zur Startseite')}>
            <ArrowLeft size={18} />
          </button>
          {/* While searching, only the way back, the search and its results are shown. */}
          {!searching && (
            <h2 style={{ margin: 0 }}>
              <Archive size={18} style={{ verticalAlign: '-3px', marginRight: 6 }} />
              {t('Archiv')}
            </h2>
          )}
          {overview?.archiveUnlocked && !searching && <OverviewTitleActions onReload={load} searchVisible={always || searchOpen || query !== ''} onSearch={() => setSearchOpen(true)} />}
          <div className="spacer" />
          {overview && overview.archiveLock !== 'none' && overview.archiveUnlocked && !searching && (
            <button
              className="btn"
              onClick={async () => {
                try {
                  setOverview(await api.lockArchive());
                  setVaults(null);
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <Lock size={15} /> {t('Archiv sperren')}
            </button>
          )}
        </div>
        {!overview ? (
          <div className="faint">{t('Lädt …')}</div>
        ) : !overview.archiveUnlocked ? (
          <div className="archive-locked">
            <ArchiveUnlock
              mode={overview.archiveLock}
              onUnlocked={(o) => {
                setOverview(o);
                void api.vaults(true).then(setVaults, toastError);
              }}
            />
          </div>
        ) : !vaults ? (
          <div className="faint">{t('Lädt …')}</div>
        ) : query.trim() ? (
          <div {...nav.listProps}>
            <SearchResults key={reloads} query={query.trim()} vaults={vaults} archive />
          </div>
        ) : (
          <>
            <p className="hint" style={{ marginTop: 0 }}>
              {t('Archivierte Vaults sind auf der Startseite und in der Suche ausgeblendet.')}
              {overview.archiveLock === 'none' ? t(' Schutz per Passwort oder PIN lässt sich im Konto unter „Archiv“ einrichten.') : t(' Ohne Entsperrung lassen sie sich auch per Link nicht öffnen.')}
            </p>
            <VaultSection
              id="archive"
              title={t('Archivierte Vaults')}
              group={null}
              groupId={null}
              layout="grid"
              sort="name-asc"
              collapsed={false}
              vaults={vaults}
              groups={[]}
              actions={actions}
              archiveMode
              empty={t('Das Archiv ist leer. Vaults lassen sich auf der Startseite über das Kontextmenü archivieren.')}
              onChange={() => {}}
            />
          </>
        )}
      </main>
    </div>
  );
}
