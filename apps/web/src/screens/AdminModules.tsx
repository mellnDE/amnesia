/**
 * 2.36 D: Administration › Module (variant A of vorschau-module-admin.html): the list on the left (installed, then
 * built-in), the chosen module on the right – on/off, who sees it, its rights, update and uninstall. Installing uploads
 * the ZIP at once; the server keeps a new module off and for nobody until the admin confirms its rights here (with the
 * version they saw, Sonnet B-05). Address `#/admin/module[/<id>]`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '@vault/api-client';
import { Check, Globe, KeyRound, Minus, Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import {
  MODULE_LIMITS,
  MODULE_PERMISSION_TEXT,
  getLanguage,
  t,
  type GroupDTO,
  type ModuleAccess,
  type ModuleAdminDTO,
  type ModuleInstallResult,
  type ModulePermission,
  type ModuleTrustedKeyDTO,
} from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { formatBytes } from '../lib/util';
import { confirm, EmptyState, LoadFailed, Modal } from '../components/ui';
import { Segmented, Toggle } from '../components/settings-ui';
import { moduleIcon } from '../modules/icons';
import { refreshModules } from '../modules/store';
import { MODULES } from '../modules/registry';

const nameOf = (m: Pick<ModuleAdminDTO, 'name' | 'manifest'>) => m.manifest.i18n?.[getLanguage()]?.name ?? m.name;

function ModIcon({ icon }: { icon: string }) {
  const Icon = moduleIcon(icon);
  return (
    <span className="am-ico" aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

/** One right in plain words; the warning where it can carry content out (Sonnet R1-04). */
function Perm({ p, mark, kind, state }: { p: ModulePermission; mark: ReactNode; kind?: 'add' | 'rm'; state?: string }) {
  const text = MODULE_PERMISSION_TEXT[p];
  return (
    <div className={`am-perm${kind ? ` is-${kind}` : ''}`}>
      <span className="am-perm-mark" aria-hidden="true">
        {mark}
      </span>
      <div>
        <b>{t(text.label)}</b>
        {state && <span className="sr-only"> ({state})</span>}
        {text.warn && kind !== 'rm' ? <div className="am-warn">⚠ {t(text.warn)}</div> : <div className="am-faint">{t(text.desc)}</div>}
      </div>
    </div>
  );
}

/** One external network permission (`net:<host>`), with explicit proxy warning. */
function NetPerm({ perm, mark, kind, state }: { perm: string; mark: ReactNode; kind?: 'add' | 'rm'; state?: string }) {
  const host = perm.startsWith('net:') ? perm.slice(4) : perm;
  return (
    <div className={`am-perm${kind ? ` is-${kind}` : ''}`}>
      <span className="am-perm-mark" aria-hidden="true">
        {mark}
      </span>
      <div>
        <b>
          <Globe size={13} className="am-inline-ico" aria-hidden="true" /> {host}
        </b>
        {state && <span className="sr-only"> ({state})</span>}
        {kind !== 'rm' && <div className="am-warn">⚠ {t('Darf Anfragen über den Server-Proxy an diesen Host senden')}</div>}
      </div>
    </div>
  );
}

const accessOptions = (): { value: ModuleAccess; label: string }[] => [
  { value: 'all', label: t('Alle') },
  { value: 'groups', label: t('Gruppen') },
  { value: 'none', label: t('Niemand') },
];

function GroupChips({ groups, value, onChange, disabled }: { groups: GroupDTO[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  if (!groups.length) return <div className="am-faint">{t('Noch keine Gruppen angelegt.')}</div>;
  return (
    <div className="am-chips">
      {groups.map((g) => {
        const on = value.includes(g.id);
        return (
          <button key={g.id} type="button" className={`am-chip${on ? ' is-on' : ''}`} aria-pressed={on} disabled={disabled} onClick={() => onChange(on ? value.filter((x) => x !== g.id) : [...value, g.id])}>
            {g.name}
          </button>
        );
      })}
    </div>
  );
}

type RunnerStatus = { configured: boolean; ok: boolean; node?: string; isolation?: string; error?: string };

export function ModulesTab({ selected, onSelect }: { selected: string | null; onSelect: (id: string | null) => void }) {
  const [mods, setMods] = useState<ModuleAdminDTO[] | null>(null);
  const [runner, setRunner] = useState<RunnerStatus | null>(null);
  const [groups, setGroups] = useState<GroupDTO[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The dialog after an upload or "Rechte prüfen". */
  const [review, setReview] = useState<Review | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The module whose "Update hochladen" was used: an archive of another module is pointed out (D-04). */
  const updateFor = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = () => {
    setFailed(false);
    return Promise.all([api.adminModules(), api.adminGroups().catch(() => [] as GroupDTO[])]).then(
      ([res, g]) => {
        setMods(res.modules);
        setRunner(res.runner ?? null);
        setGroups(g);
      },
      () => setFailed(true),
    );
  };
  useEffect(() => {
    void load();
  }, []);

  const replace = (m: ModuleAdminDTO) => {
    setMods((list) => (list ? (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m].sort((a, b) => a.id.localeCompare(b.id))) : [m]));
    // The admin's own pill follows at once.
    void refreshModules();
  };

  const upload = async (f: File) => {
    const expected = updateFor.current;
    updateFor.current = null;
    if (f.size > MODULE_LIMITS.uploadBytes) return toast(t('Das Modul ist zu groß (höchstens 20 MB)'), 'error');
    setBusy(true);
    try {
      const res = await api.installModule(f);
      replace(res.module);
      onSelect(res.module.id);
      if (expected && expected !== res.module.id) toast(t('Das Archiv enthält ein anderes Modul („{name}“) – es wurde als eigenes Modul installiert.', { name: nameOf(res.module) }), 'info');
      if (res.module.pending) setReview({ result: res, offerAccess: !res.update || neverShared(res.module), fresh: !res.update });
      else {
        const msg = res.update?.downgrade
          ? t('„{name}“ auf die ältere Version {version} zurückgesetzt', { name: nameOf(res.module), version: res.module.version })
          : t('„{name}“ auf Version {version} aktualisiert', { name: nameOf(res.module), version: res.module.version });
        // Rights the new version no longer asks for were taken back by the server (D-07).
        const gone = res.removed.filter((p) => p !== 'storage').map((p) => t(MODULE_PERMISSION_TEXT[p].label));
        toast(gone.length ? `${msg}. ${t('Entfallene Rechte: {list}', { list: gone.join(', ') })}` : msg, 'success');
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const pick = (forId: string | null = null) => {
    updateFor.current = forId;
    fileRef.current?.click();
  };

  // An address naming no module (#/admin/module/foo) is put right once the list is there (D-08).
  const known = (id: string) => !!mods?.some((m) => m.id === id) || id === 'ai' || id === 'learn';
  useEffect(() => {
    if (mods && selected && !known(selected)) onSelect(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mods, selected]);

  // Narrow screens: the details sit below the list – a choice scrolls them into view (D-09).
  useEffect(() => {
    if (selected && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches) panelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [selected]);
  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept=".zip,application/zip"
      hidden
      data-testid="module-upload"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) void upload(f);
      }}
    />
  );

  if (failed) return <LoadFailed onRetry={() => void load()} />;
  if (!mods) return <div className="am-skel" aria-busy="true" />;

  const builtins = MODULES.filter((m) => m.manifest.id !== 'home');
  const current = mods.find((m) => m.id === selected) ?? null;
  const builtinSel = !current ? (builtins.find((b) => b.manifest.id === selected) ?? null) : null;
  const anyBackend = mods.some((m) => m.hasBackend);

  return (
    <div className="admin-modules">
      {fileInput}
      <div className="am-head">
        <span className="am-muted">{t('Module erweitern den Server um eigene Seiten. Installierte Module laufen abgeschottet.')}</span>
        <button type="button" className="btn" onClick={() => setKeysOpen(true)}>
          <KeyRound size={14} /> {t('Schlüssel verwalten')}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => pick()}>
          <Upload size={14} /> {busy ? t('Wird installiert …') : t('Modul installieren')}
        </button>
      </div>
      {anyBackend && runner && (
        !runner.configured ? (
          <div className="am-warnbox am-runner-banner" role="status">
            {t('Kein Modul-Runner eingerichtet – Module mit Backend können ohne Runner-Container nicht ausgeführt werden.')}
          </div>
        ) : !runner.ok ? (
          <div className="am-warnbox am-runner-banner" role="status">
            {runner.error
              ? t('Modul-Runner nicht erreichbar ({error}) – Module mit Backend können derzeit nicht ausgeführt werden.', { error: runner.error })
              : t('Modul-Runner nicht erreichbar – Module mit Backend können derzeit nicht ausgeführt werden.')}
          </div>
        ) : (
          <div className="am-runner-ok" role="status">
            <span className="am-tag is-ok">{t('Modul-Runner aktiv')}</span>
            {(runner.node || runner.isolation) && (
              <span className="am-faint">{[runner.node ? `Node ${runner.node}` : '', runner.isolation ?? ''].filter(Boolean).join(' · ')}</span>
            )}
          </div>
        )
      )}
      <div className="am-split">
        <nav className="am-list" aria-label={t('Module')}>
          <div className="am-sep">{t('Installiert')}</div>
          {!mods.length && <div className="am-faint am-empty">{t('Noch keine Module installiert.')}</div>}
          {mods.map((m) => (
            <button key={m.id} type="button" aria-current={selected === m.id ? 'true' : undefined} className={`am-li${selected === m.id ? ' is-on' : ''}`} data-module-id={m.id} onClick={() => onSelect(m.id)}>
              <ModIcon icon={m.icon} />
              <span className="am-grow">
                <span className="am-nm">{nameOf(m)}</span>
                <span className="am-faint">
                  {m.version} · {m.pending ? t('wartet auf Freigabe') : m.access === 'all' ? t('alle') : m.access === 'groups' ? t('{n} Gruppen', { n: m.groupIds.length }) : t('niemand')}
                </span>
              </span>
              <span className="am-tags">
                {m.trusted ? <span className="am-tag is-ok">{t('Vertraut')}</span> : m.signatureValid ? <span className="am-tag">{t('Signiert')}</span> : null}
                {m.hasBackend && <span className="am-tag">{t('Backend')}</span>}
                {m.pending ? <span className="am-tag is-warn">{t('Rechte')}</span> : m.enabled ? <span className="am-tag is-ok">{t('an')}</span> : <span className="am-tag is-off">{t('aus')}</span>}
              </span>
            </button>
          ))}
          <div className="am-sep">{t('Eingebaut')}</div>
          {builtins.map((b) => (
            <button key={b.manifest.id} type="button" aria-current={selected === b.manifest.id ? 'true' : undefined} className={`am-li${selected === b.manifest.id ? ' is-on' : ''}`} onClick={() => onSelect(b.manifest.id)}>
              <span className="am-ico" aria-hidden="true">
                <b.icon size={16} />
              </span>
              <span className="am-grow">
                <span className="am-nm">{b.label()}</span>
                <span className="am-faint">{t('eingebaut')}</span>
              </span>
              <span className="am-tag">{t('fest')}</span>
            </button>
          ))}
        </nav>
        <div className="am-panel" ref={panelRef}>
          {current ? (
            <Detail
              key={current.id}
              m={current}
              groups={groups}
              runner={runner}
              onChange={replace}
              onReview={() =>
                setReview({
                  result: {
                    module: current,
                    update: null,
                    added: current.requested.filter((p) => p !== 'storage' && !current.granted.includes(p)),
                    removed: [],
                    netAdded: current.netRequested.filter((n) => !current.netGranted.includes(n)),
                    netRemoved: [],
                  },
                  offerAccess: neverShared(current),
                  fresh: false,
                })
              }
              onUpdate={() => pick(current.id)}
              busy={busy}
              onRemoved={() => {
                setMods((l) => (l ?? []).filter((x) => x.id !== current.id));
                onSelect(null);
                void refreshModules();
              }}
            />
          ) : builtinSel ? (
            <div className="am-builtin">
              <div className="am-row">
                <span className="am-ico" aria-hidden="true">
                  <builtinSel.icon size={16} />
                </span>
                <h3>{builtinSel.label()}</h3>
              </div>
              <p className="am-muted">
                {builtinSel.manifest.id === 'ai'
                  ? t('Eingebautes Modul. Einstellungen im Reiter „Ask AI“; sichtbar, sobald ein Modell eingerichtet ist und der Nutzer Ask AI verwenden darf.')
                  : t('Eingebautes Modul. Sichtbar, sobald der Nutzer einen Kurs öffnen kann.')}
              </p>
            </div>
          ) : (
            <EmptyState compact title={t('Kein Modul gewählt')} hint={t('Wähle links ein Modul oder installiere eines als ZIP.')} />
          )}
        </div>
      </div>
      {review && (
        <ReviewDialog
          review={review}
          groups={groups}
          onDone={(m) => {
            setReview(null);
            if (m) replace(m);
          }}
          onDiscard={async () => {
            const m = review.result.module;
            // Stays open when it fails (D-05).
            await api.uninstallModule(m.id);
            setMods((l) => (l ?? []).filter((x) => x.id !== m.id));
            onSelect(null);
            void refreshModules();
            setReview(null);
          }}
          onStale={() => {
            // Another version was installed meanwhile (409): fresh data, the admin looks again (D-02).
            setReview(null);
            toast(t('Das Modul wurde inzwischen aktualisiert – bitte die Rechte erneut prüfen'), 'error');
            void load();
          }}
        />
      )}
      {keysOpen && (
        <KeysDialog
          onClose={() => setKeysOpen(false)}
          onChanged={() => {
            void load();
            void refreshModules();
          }}
        />
      )}
    </div>
  );
}

function Detail({
  m,
  groups,
  runner,
  onChange,
  onReview,
  onUpdate,
  onRemoved,
  busy,
}: {
  m: ModuleAdminDTO;
  groups: GroupDTO[];
  runner: RunnerStatus | null;
  onChange: (m: ModuleAdminDTO) => void;
  onReview: () => void;
  onUpdate: () => void;
  onRemoved: () => void;
  busy: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const save = async (patch: Parameters<typeof api.patchModule>[1]) => {
    setSaving(true);
    try {
      onChange(await api.patchModule(m.id, patch));
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    const ok = await confirm({
      title: t('„{name}“ deinstallieren?', { name: nameOf(m) }),
      message: t('Die Dateien des Moduls und alles, was es für die Nutzer gespeichert hat, werden gelöscht. Das lässt sich nicht rückgängig machen.'),
      okLabel: t('Deinstallieren'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.uninstallModule(m.id);
      toast(t('„{name}“ deinstalliert', { name: nameOf(m) }), 'success');
      onRemoved();
    } catch (e) {
      toastError(e);
    }
  };
  const date = new Date(m.updatedAt).toLocaleDateString(getLanguage() === 'en' ? 'en-US' : 'de-DE');
  return (
    <div className="am-detail" data-testid="module-detail">
      <div className="am-row">
        <ModIcon icon={m.icon} />
        <div className="am-grow">
          <div className="am-row am-badges">
            <h3>{nameOf(m)}</h3>
            {m.trusted && <span className="am-tag is-ok">{t('Vertraut')}</span>}
            {!m.trusted && m.signatureValid && <span className="am-tag">{t('Signiert')}</span>}
            {m.hasBackend && <span className="am-tag">{t('Backend')}</span>}
          </div>
          <div className="am-faint">
            {t('Version {version} · {size} · Stand {date} · Adresse #/m/{id}', { version: m.version, size: formatBytes(m.size), date, id: m.id })}
          </div>
        </div>
        <Toggle label={t('Eingeschaltet')} checked={m.enabled} disabled={m.pending || saving} onChange={(enabled) => void save({ enabled })} />
      </div>
      {m.pending && (
        <div className="am-warnbox" role="status">
          <span className="am-grow">{t('Das Modul verlangt Rechte, die noch nicht bestätigt sind. Bis dahin ist es aus.')}</span>
          <button type="button" className="btn small primary" onClick={onReview}>
            {t('Rechte prüfen')}
          </button>
        </div>
      )}
      {m.hasBackend && runner && (!runner.configured || !runner.ok) && (
        <div className="am-warnbox" role="status">
          {t('Dieses Modul enthält ein Backend, aber der Modul-Runner ist nicht verfügbar.')}
        </div>
      )}
      {(m.signedBy || m.trustedRequested || m.trusted) && (
        <section className="am-sec">
          <h4>{t('Signatur & Vertrauen')}</h4>
          <div className="am-trust-row">
            <div className="am-grow">
              {m.signatureValid ? (
                <span className="am-sig-ok">
                  <ShieldCheck size={14} aria-hidden="true" />{' '}
                  {t('Signatur gültig (ed25519): {name}', { name: m.signatureKeyName ?? m.signedBy ?? '–' })}
                </span>
              ) : (
                <span className="am-warn">{t('Signatur nicht mehr vertrauenswürdig (Schlüssel entfernt)')}</span>
              )}
            </div>
            {m.trusted ? (
              <button type="button" className="btn small" disabled={saving} onClick={() => void save({ trusted: false, revision: m.revision })}>
                {t('Vertrauen entziehen')}
              </button>
            ) : (
              m.trustedRequested &&
              m.signatureValid &&
              !m.pending && (
                <button
                  type="button"
                  className="btn small"
                  disabled={saving}
                  onClick={() => void save({ confirm: true, trusted: true, confirmTrust: true, revision: m.revision })}
                >
                  {t('Als ‚vertraut‘ freigeben')}
                </button>
              )
            )}
          </div>
        </section>
      )}
      <section className="am-sec">
        <h4>{t('Wer sieht das Modul')}</h4>
        <Segmented label={t('Wer sieht das Modul')} value={m.access} options={accessOptions()} disabled={saving} onChange={(access) => void save({ access })} />
        {m.access === 'groups' && <GroupChips groups={groups} value={m.groupIds} disabled={saving} onChange={(groupIds) => void save({ groupIds })} />}
      </section>
      <section className="am-sec">
        <h4>{t('Rechte')}</h4>
        {m.requested.map((p) => (
          <Perm key={p} p={p} mark={p === 'storage' || m.granted.includes(p) ? <Check size={14} /> : '?'} state={p === 'storage' || m.granted.includes(p) ? t('bestätigt') : t('nicht bestätigt')} />
        ))}
        {m.netRequested.map((n) => (
          <NetPerm key={n} perm={n} mark={m.netGranted.includes(n) ? <Check size={14} /> : '?'} state={m.netGranted.includes(n) ? t('bestätigt') : t('nicht bestätigt')} />
        ))}
      </section>
      <div className="am-foot">
        <button type="button" className="btn" disabled={busy} onClick={onUpdate}>
          <Upload size={14} /> {t('Update hochladen')}
        </button>
        <button type="button" className="btn danger" onClick={() => void remove()}>
          {t('Deinstallieren')}
        </button>
      </div>
    </div>
  );
}

/** A dialog after an upload or "Rechte prüfen". `offerAccess`: never shared yet – who sees it is asked here too (D-03). */
interface Review {
  result: ModuleInstallResult;
  offerAccess: boolean;
  /** Right after uploading a new module: "Abbrechen" removes it again. */
  fresh: boolean;
}

/** Never confirmed, shared or switched on: a new module, also when its first dialog was closed (D-03). */
const neverShared = (m: ModuleAdminDTO) => !m.granted.length && m.access === 'none' && !m.enabled;

function ReviewDialog({ review, groups, onDone, onDiscard, onStale }: { review: Review; groups: GroupDTO[]; onDone: (m: ModuleAdminDTO | null) => void; onDiscard: () => Promise<void>; onStale: () => void }) {
  const { result, offerAccess, fresh } = review;
  const m = result.module;
  const isUpdate = !!result.update;
  const [access, setAccess] = useState<ModuleAccess>('none');
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const needsWriteConfirm = m.requested.some((p) => (p === 'notes:write' || p === 'notes:delete') && !m.granted.includes(p));
  const canTrust = !!m.trustedRequested && m.signatureValid;
  const [writeConfirmed, setWriteConfirmed] = useState(false);
  const [trustConfirmed, setTrustConfirmed] = useState(() => !!m.trusted && canTrust);
  const ok = async (enabled: boolean) => {
    setSaving(true);
    try {
      const next = await api.patchModule(m.id, {
        confirm: true,
        revision: m.revision,
        ...(needsWriteConfirm ? { confirmWrite: true as const } : {}),
        ...(canTrust && trustConfirmed ? { trusted: true, confirmTrust: true as const } : {}),
        ...(m.trusted && (!canTrust || !trustConfirmed) ? { trusted: false } : {}),
        ...(enabled ? { enabled: true } : {}),
        ...(offerAccess ? { access, ...(access === 'groups' ? { groupIds } : {}) } : {}),
      });
      toast(fresh ? t('„{name}“ installiert', { name: nameOf(m) }) : t('Rechte von „{name}“ bestätigt', { name: nameOf(m) }), 'success');
      onDone(next);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return onStale();
      toastError(e);
      setSaving(false);
    }
  };
  const discard = async () => {
    setSaving(true);
    try {
      await onDiscard();
    } catch (e) {
      toastError(e);
      setSaving(false);
    }
  };
  const kept = m.requested.filter((p) => !result.added.includes(p));
  const netKept = m.netRequested.filter((n) => !result.netAdded.includes(n));
  const title = fresh ? t('„{name}“ installieren?', { name: nameOf(m) }) : isUpdate ? `${nameOf(m)} ${result.update!.from} → ${m.version}` : t('Rechte von „{name}“ prüfen', { name: nameOf(m) });
  const blocked = saving || (needsWriteConfirm && !writeConfirmed) || (offerAccess && access === 'groups' && !groupIds.length);
  return (
    <Modal
      title={title}
      size="md"
      className="am-dialog"
      onClose={() => !saving && onDone(null)}
      footer={
        <>
          {fresh ? (
            <button type="button" className="btn" disabled={saving} onClick={() => void discard()}>
              {t('Abbrechen')}
            </button>
          ) : (
            <button type="button" className="btn" disabled={saving} onClick={() => onDone(null)}>
              {t('Später')}
            </button>
          )}
          {!fresh && !offerAccess && (
            // Confirms without switching on: a module the admin had switched off stays off (D-07).
            <button type="button" className="btn" disabled={blocked} onClick={() => void ok(false)}>
              {t('Nur bestätigen')}
            </button>
          )}
          <button type="button" className="btn primary" disabled={blocked} onClick={() => void ok(true)}>
            {fresh ? t('Installieren') : t('Bestätigen und einschalten')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <div className="am-row">
          <ModIcon icon={m.icon} />
          <div className="am-faint">{fresh ? t('Version {version} · {size}', { version: m.version, size: formatBytes(m.size) }) : t('Das Modul bleibt aus, bis du die Änderungen bestätigst.')}</div>
        </div>
        {result.update?.downgrade && <div className="am-warnbox">{t('Das ist eine ältere Version als die bisher installierte.')}</div>}
        <section className="am-sec">
          <h4>{fresh || !isUpdate ? t('Das Modul möchte') : t('Rechte')}</h4>
          {!isUpdate
            ? [
                ...m.requested.map((p) => <Perm key={p} p={p} mark={result.added.includes(p) || fresh ? '•' : <Check size={14} />} state={result.added.includes(p) || fresh ? t('neu') : t('bestätigt')} />),
                ...m.netRequested.map((n) => <NetPerm key={n} perm={n} mark={result.netAdded.includes(n) || fresh ? '•' : <Check size={14} />} state={result.netAdded.includes(n) || fresh ? t('neu') : t('bestätigt')} />),
              ]
            : [
                ...result.added.map((p) => <Perm key={`a${p}`} p={p} mark={<Plus size={14} />} kind="add" state={t('neu')} />),
                ...result.netAdded.map((n) => <NetPerm key={`na${n}`} perm={n} mark={<Plus size={14} />} kind="add" state={t('neu')} />),
                ...kept.map((p) => <Perm key={`k${p}`} p={p} mark="=" state={t('unverändert')} />),
                ...netKept.map((n) => <NetPerm key={`nk${n}`} perm={n} mark="=" state={t('unverändert')} />),
                ...result.removed.map((p) => <Perm key={`r${p}`} p={p} mark={<Minus size={14} />} kind="rm" state={t('entfällt')} />),
                ...result.netRemoved.map((n) => <NetPerm key={`nr${n}`} perm={n} mark={<Minus size={14} />} kind="rm" state={t('entfällt')} />),
              ]}
        </section>
        {needsWriteConfirm && (
          <div className="am-warnbox is-danger">
            <div>
              <strong>{t('Schreib- oder Löschzugriff auf Notizen')}</strong>
              <div>{t('Dieses Modul darf Notizen in deinen Vaults anlegen, verändern oder löschen.')}</div>
            </div>
            <label className="am-check">
              <input type="checkbox" checked={writeConfirmed} onChange={(e) => setWriteConfirmed(e.target.checked)} />
              <span>{t('Ich bin mir bewusst, dass dieses Modul Notizen verändern oder löschen darf')}</span>
            </label>
          </div>
        )}
        {m.trustedRequested && (
          <div className="am-trustbox">
            {m.signatureValid ? (
              <div className="am-sig-ok">
                <ShieldCheck size={15} aria-hidden="true" />
                <span>{t('Signatur gültig (ed25519): {name}', { name: m.signatureKeyName ?? m.signedBy ?? '–' })}</span>
              </div>
            ) : (
              <div className="am-warn">{t('Signatur ungültig oder Schlüssel nicht hinterlegt')}</div>
            )}
            <label className="am-check">
              <input type="checkbox" checked={trustConfirmed} disabled={!m.signatureValid} onChange={(e) => setTrustConfirmed(e.target.checked)} />
              <span>{t('Als ‚vertraut‘ freigeben')}</span>
            </label>
          </div>
        )}
        <div className="am-warnbox">
          {m.netRequested.length > 0
            ? t('Das Modul läuft abgeschottet: ohne Zugang zu deiner Sitzung, Netz nur über den Proxy für die genannten Hosts – und nie mit mehr, als der jeweilige Nutzer selbst darf.')
            : t('Das Modul läuft abgeschottet: ohne Zugang zu deiner Sitzung, ohne Netz, nur mit diesen Rechten – und nie mit mehr, als der jeweilige Nutzer selbst darf.')}
        </div>
        {offerAccess && (
          <section className="am-sec">
            <h4>{t('Wer sieht es danach')}</h4>
            <Segmented label={t('Wer sieht es danach')} value={access} options={accessOptions().map((o) => (o.value === 'none' ? { ...o, label: t('Niemand (später freigeben)') } : o))} onChange={setAccess} />
            {access === 'groups' && <GroupChips groups={groups} value={groupIds} onChange={setGroupIds} />}
          </section>
        )}
      </div>
    </Modal>
  );
}

/** Trusted ed25519 signing keys management dialog. */
function KeysDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [keys, setKeys] = useState<ModuleTrustedKeyDTO[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState('');
  const [publicKeyPem, setPublicKeyPem] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => {
    setFailed(false);
    return api.moduleTrustedKeys().then(
      (res) => setKeys(res.keys),
      () => setFailed(true),
    );
  };
  useEffect(() => {
    void load();
  }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !publicKeyPem.trim() || saving) return;
    setSaving(true);
    try {
      const res = await api.addModuleTrustedKey({ name: name.trim(), publicKeyPem: publicKeyPem.trim() });
      setKeys((list) => [res.key, ...(list ?? [])]);
      setName('');
      setPublicKeyPem('');
      toast(t('Schlüssel hinzugefügt'), 'success');
      onChanged();
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (k: ModuleTrustedKeyDTO) => {
    const ok = await confirm({
      title: t('Schlüssel „{name}“ entfernen?', { name: k.name }),
      message: t('Module, die mit diesem Schlüssel signiert wurden, verlieren ihren Vertrauensstatus und werden deaktiviert.'),
      okLabel: t('Entfernen'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.removeModuleTrustedKey(k.id);
      setKeys((list) => (list ?? []).filter((x) => x.id !== k.id));
      toast(t('Schlüssel entfernt'), 'success');
      onChanged();
    } catch (err) {
      toastError(err);
    }
  };

  const dateLocale = getLanguage() === 'en' ? 'en-US' : 'de-DE';

  return (
    <Modal
      title={t('Vertrauenswürdige Signaturschlüssel')}
      size="md"
      className="am-dialog"
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          {t('Schließen')}
        </button>
      }
    >
      <div className="modal-body">
        <p className="am-muted" style={{ marginTop: 0 }}>
          {t('Öffentliche ed25519-Schlüssel, deren signierte Module als vertrauenswürdig freigegeben werden dürfen.')}
        </p>
        {failed ? (
          <LoadFailed onRetry={() => void load()} />
        ) : !keys ? (
          <div className="am-faint">{t('Lädt …')}</div>
        ) : !keys.length ? (
          <div className="am-faint">{t('Noch keine Schlüssel hinterlegt.')}</div>
        ) : (
          <div className="am-key-list">
            {keys.map((k) => (
              <div key={k.id} className="am-key-row">
                <div className="am-grow">
                  <b>{k.name}</b>
                  <span className="am-faint am-mono">{k.fingerprint}</span>
                  <span className="am-faint">{t('Hinzugefügt am {date}', { date: new Date(k.addedAt).toLocaleDateString(dateLocale) })}</span>
                </div>
                <button type="button" className="icon-btn" title={t('Entfernen')} aria-label={t('Schlüssel entfernen')} onClick={() => void remove(k)}>
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        )}
        <form className="am-sec am-key-form" onSubmit={(e) => void add(e)}>
          <h4>{t('Neuen Schlüssel hinzufügen')}</h4>
          <label className="am-field">
            <span className="am-faint">{t('Name')}</span>
            <input className="input" value={name} maxLength={80} placeholder={t('z. B. Eigener Build-Schlüssel')} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="am-field">
            <span className="am-faint">{t('Öffentlicher Schlüssel (PEM)')}</span>
            <textarea
              className="input mono"
              rows={4}
              value={publicKeyPem}
              placeholder={'-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----'}
              onChange={(e) => setPublicKeyPem(e.target.value)}
            />
          </label>
          <div className="am-foot">
            <button type="submit" className="btn primary" disabled={saving || !name.trim() || !publicKeyPem.trim()}>
              {saving ? t('Wird gespeichert …') : t('Schlüssel hinzufügen')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
