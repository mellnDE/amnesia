import { useHeldHeight } from '../../lib/held-height';
import { useEffect, useRef, useState } from 'react';
import { Download, FileText, Link2, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { AI_SKILL_NAME, t, type AiSkillAdminDTO, type AiSkillDetail, type AiSkillDTO, type AiSkillImportResult } from '@vault/shared';
import { ApiError } from '@vault/api-client';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';
import { updateSettings, useSettings } from '../../lib/settings';
import { download } from '../../lib/util';
import { confirm, EmptyState, Modal, openMenu, prompt, Skeleton } from '../../components/ui';
import { SettingItem, SettingsHeading, Toggle } from '../../components/settings-ui';
import { AccessFields } from './AccessFields';
import { loadSkills } from './store';

/**
 * Skills (2.14) in the settings: the user's own plus the global ones they may use (each can be switched off for
 * themselves), or – with `admin` – the global skills with their access. Import from a zip / .skill / SKILL.md or an
 * address (also a GitHub folder), write one in the dialog, look at its files, export it.
 */
export function SkillsPanel({ admin = false, canAdd = true }: { admin?: boolean; canAdd?: boolean }) {
  const [list, setList] = useState<(AiSkillDTO | AiSkillAdminDTO)[] | null>(null);
  const [open, setOpen] = useState<AiSkillDTO | AiSkillAdminDTO | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  // 103 px: the empty state, the most common first state (measured).
  const held = useHeldHeight(admin ? 'vault.held.skills.admin' : 'vault.held.skills', list === null && !loadError, 103);
  /** Skills whose admin switch is on its way to the server (W-18: optimistic, disabled meanwhile). */
  const [switching, setSwitching] = useState<Set<string>>(new Set());
  const file = useRef<HTMLInputElement>(null);
  const off = useSettings((s) => s.settings.ai.skillsOff);
  const load = () =>
    (admin ? api.adminAiSkills() : api.aiSkills())
      .then((l) => {
        setList(l);
        setLoadError(false);
        if (!admin) void loadSkills();
      })
      .catch((e) => {
        setLoadError(true);
        toastError(e);
      });
  useEffect(() => {
    void load();
  }, []);

  /** Runs an import; a name that is taken asks whether to replace it. */
  const runImport = async (go: (replace: boolean) => Promise<AiSkillImportResult>) => {
    setBusy(true);
    try {
      let r: AiSkillImportResult;
      try {
        r = await go(false);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        if (!(await confirm({ title: t('Skill ersetzen?'), message: e.message, okLabel: t('Ersetzen') }))) return;
        r = await go(true);
      }
      toast(r.skills.length === 1 ? t('Skill „{name}“ importiert', { name: r.skills[0].name }) : t('{n} Skills importiert', { n: r.skills.length }), 'success');
      for (const w of r.warnings) toast(w);
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const importFile = (f: File) => runImport(async (replace) => api.importAiSkill(f.name, await f.arrayBuffer(), { replace, admin }));
  const importUrl = async () => {
    const url = await prompt({
      title: t('Skill von einer Adresse'),
      label: t('Adresse'),
      placeholder: 'https://github.com/…/skills/pdf',
      okLabel: t('Importieren'),
      hint: t('Eine .zip- oder .skill-Datei, eine SKILL.md oder ein Ordner auf GitHub.'),
    });
    if (url?.trim()) await runImport((replace) => api.importAiSkillUrl(url.trim(), { replace, admin }));
  };
  const setActive = (s: AiSkillDTO, on: boolean) => {
    if (admin) {
      const flip = (v: boolean) => setList((l) => (l ?? []).map((x) => (x.id === s.id ? { ...x, enabled: v } : x)));
      const done = () =>
        setSwitching((set) => {
          const next = new Set(set);
          next.delete(s.id);
          return next;
        });
      flip(on);
      setSwitching((set) => new Set(set).add(s.id));
      api.updateAdminAiSkill(s.id, { enabled: on }).then(
        () => {
          done();
          void load();
        },
        (e) => {
          flip(!on);
          done();
          toastError(e);
        },
      );
      return;
    }
    const next = on ? off.filter((id) => id !== s.id) : [...new Set([...off, s.id])];
    updateSettings({ ai: { skillsOff: next } });
    setList((l) => (l ?? []).map((x) => (x.id === s.id ? { ...x, active: on } : x)));
    void loadSkills();
  };
  const remove = async (s: AiSkillDTO) => {
    if (!(await confirm({ title: t('Skill „{name}“ löschen?', { name: s.name }), message: t('Der Skill und seine Dateien werden gelöscht.'), okLabel: t('Löschen'), danger: true }))) return;
    try {
      await (admin ? api.deleteAdminAiSkill(s.id) : api.deleteAiSkill(s.id));
      await load();
    } catch (e) {
      toastError(e);
    }
  };
  const mine = (s: AiSkillDTO) => admin || s.scope === 'own';

  return (
    <>
      <SettingsHeading>{admin ? t('Skills für alle') : t('Skills')}</SettingsHeading>
      <p className="setting-desc">
        {admin
          ? t('Skills im Agent-Skills-Format (SKILL.md mit Anleitung, dazu Referenzen und Skripte). Globale Skills stehen allen bzw. den gewählten Benutzern zur Verfügung.')
          : t('Anleitungen für wiederkehrende Aufgaben im Agent-Skills-Format. Im Chat rufst du sie mit „/name“ auf; passende Skills kann die KI auch selbst laden.')}
      </p>
      {(admin || canAdd) && (
        <div className="ai-skills-actions">
          <button className="btn" disabled={busy} onClick={() => file.current?.click()}>
            <Upload size={14} /> {t('Importieren …')}
          </button>
          <button className="btn" disabled={busy} onClick={() => void importUrl()}>
            <Link2 size={14} /> {t('Von Adresse …')}
          </button>
          <button className="btn" disabled={busy} onClick={() => setOpen('new')}>
            <Plus size={14} /> {t('Neuer Skill')}
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept=".zip,.skill,.md"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
        </div>
      )}
      <div ref={held.ref} style={held.style}>
      {list === null ? (
        loadError ? (
          <EmptyState
            compact
            title={t('Die Skills konnten nicht geladen werden.')}
            action={
              <button className="btn small" onClick={() => void load()}>
                {t('Erneut versuchen')}
              </button>
            }
          />
        ) : (
          <Skeleton variant="rows" count={2} height={50} />
        )
      ) : list.length === 0 ? (
        <EmptyState
          compact
          icon={<Sparkles size={20} />}
          title={admin ? t('Noch keine globalen Skills.') : t('Noch keine Skills.')}
          hint={admin || canAdd ? t('Importiere einen Skill oder lege mit „Neuer Skill“ selbst einen an.') : undefined}
        />
      ) : (
        <ul className="ai-skill-list" aria-label={t('Skills')}>
          {list.map((s) => (
            <li key={s.id} className={(admin ? s.enabled : s.active) ? '' : 'is-off'}>
              <Sparkles size={15} className="ai-skill-icon" />
              <button className="ai-skill-main" onClick={() => setOpen(s)}>
                <span className="ai-skill-name">
                  {s.name}
                  {!admin && s.scope === 'global' && <span className="badge">{t('global')}</span>}
                  {s.hasScripts && <span className="badge">{t('Skripte')}</span>}
                  {admin && 'access' in s && s.access === 'restricted' && <span className="badge">{t('eingeschränkt')}</span>}
                </span>
                <span className="ai-skill-desc">{s.description}</span>
              </button>
              <Toggle label={t('„{name}“ aktiv', { name: s.name })} checked={admin ? s.enabled : s.active} disabled={switching.has(s.id)} onChange={(on) => setActive(s, on)} />
              <button
                className="icon-btn"
                aria-label={t('Mehr zu „{name}“', { name: s.name })}
                onClick={(e) =>
                  openMenu(e, [
                    { label: mine(s) ? t('Bearbeiten') : t('Ansehen'), icon: mine(s) ? <Pencil size={14} /> : <FileText size={14} />, onClick: () => setOpen(s) },
                    { label: t('Exportieren (.zip)'), icon: <Download size={14} />, onClick: () => void download(api.aiSkillExportPath(s.id, admin), `${s.name}.zip`).catch(toastError) },
                    ...(mine(s) ? ['separator' as const, { label: t('Löschen'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(s) }] : []),
                  ])
                }
              >
                <MoreHorizontal size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      </div>
      {open && (
        <SkillDialog
          skill={open === 'new' ? null : open}
          admin={admin}
          editable={open === 'new' || mine(open)}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            void load();
          }}
        />
      )}
    </>
  );
}

/** Whether scripts of skills and code of the model can run: the sandbox container and what it offers. */
export function SandboxStatus() {
  const [s, setS] = useState<Awaited<ReturnType<typeof api.aiSandboxStatus>> | null>(null);
  const check = () =>
    api
      .aiSandboxStatus()
      .then(setS)
      .catch(() => setS(null));
  useEffect(() => {
    void check();
  }, []);
  if (!s) return null;
  return (
    <SettingItem
      name={t('Sandbox für Skripte und Code')}
      desc={
        s.ok
          ? t('Verbunden (Python {python}; {tools}). Skripte und Code laufen ohne Netz, nach Freigabe im Chat.', { python: s.python ?? '?', tools: (s.tools ?? []).join(', ') })
          : s.configured
            ? t('Nicht erreichbar: {error}. Läuft der Container „vault-sandbox“?', { error: s.error ?? '?' })
            : t('Nicht eingerichtet – Skripte von Skills und Code der KI laufen nicht. Dafür den Dienst „sandbox“ aus der Compose-Datei starten und SANDBOX_SOCKET setzen.')
      }
    >
      <span className={`badge ${s.ok ? 'badge-ok' : 'badge-warn'}`}>{s.ok ? t('Verbunden') : s.configured ? t('Fehler') : t('Aus')}</span>
      <button className="btn small" onClick={() => void check()}>
        {t('Prüfen')}
      </button>
    </SettingItem>
  );
}

/** A skill: name, description and instructions (editable when it is one's own), its files, and for the admin its access. */
function SkillDialog({ skill, admin, editable, onClose, onSaved }: { skill: AiSkillDTO | AiSkillAdminDTO | null; admin: boolean; editable: boolean; onClose: () => void; onSaved: () => void }) {
  const [detail, setDetail] = useState<AiSkillDetail | null>(skill && 'body' in skill ? (skill as AiSkillDetail) : null);
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [body, setBody] = useState(detail?.body ?? '');
  const initialAccess = useState(() => (skill && 'access' in skill ? { access: skill.access, users: skill.users, groups: skill.groups } : { access: 'all' as const, users: [] as string[], groups: [] as string[] }))[0];
  const [access, setAccess] = useState(initialAccess);
  const [viewing, setViewing] = useState<{ path: string; text: string | null } | null>(null);
  const [saving, setSaving] = useState(false);
  // W-1: an existing skill's instructions load first; until then (or after a failed load) saving would empty them.
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>(skill && !detail ? 'loading' : 'ready');
  const bodyTouched = useRef(false);
  const fetchDetail = () => {
    if (!skill) return;
    setLoadState('loading');
    api
      .aiSkill(skill.id)
      .then((d) => {
        setDetail(d);
        // Never overwrite what was typed meanwhile.
        if (!bodyTouched.current) setBody(d.body);
        setLoadState('ready');
      })
      .catch((e) => {
        setLoadState('error');
        toastError(e);
      });
  };
  useEffect(() => {
    if (!skill || detail) return;
    fetchDetail();
  }, [skill?.id]);
  const nameOk = AI_SKILL_NAME.test(name);
  const loaded = loadState === 'ready';
  const dirty =
    editable &&
    (name !== (skill?.name ?? '') ||
      description !== (skill?.description ?? '') ||
      (loaded && body !== (detail?.body ?? '')) ||
      access.access !== initialAccess.access ||
      access.users.join() !== initialAccess.users.join() ||
      access.groups.join() !== initialAccess.groups.join());
  const save = async () => {
    if (!loaded) return;
    setSaving(true);
    try {
      const input = { name, description: description.trim(), body };
      if (admin) {
        if (skill) await api.updateAdminAiSkill(skill.id, { ...input, ...access });
        else {
          const made = await api.createAdminAiSkill(input);
          if (access.access === 'restricted') await api.updateAdminAiSkill(made.id, access);
        }
      } else if (skill) await api.updateAiSkill(skill.id, input);
      else await api.createAiSkill(input);
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  const view = async (path: string) => {
    try {
      const f = await api.aiSkillFile(skill!.id, path, admin);
      setViewing({ path, text: f.text });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal
      title={skill ? (editable ? t('Skill bearbeiten') : t('Skill „{name}“', { name: skill.name })) : t('Neuer Skill')}
      onClose={onClose}
      dirty={dirty && !saving}
      wide
      className="ai-skill-dialog"
      footer={
        editable ? (
          <>
            <div className="spacer" />
            <button className="btn" onClick={onClose}>
              {t('Abbrechen')}
            </button>
            <button className="btn primary" disabled={saving || !loaded || !nameOk || !description.trim()} onClick={() => void save()}>
              {t('Speichern')}
            </button>
          </>
        ) : (
          <>
            <div className="spacer" />
            <button className="btn primary" onClick={onClose}>
              {t('Fertig')}
            </button>
          </>
        )
      }
    >
      <div className="modal-body">
        <div className="field">
          <label htmlFor="skill-name">{t('Name')}</label>
          <input id="skill-name" className="input mono" value={name} readOnly={!editable} maxLength={64} placeholder={t('z. B. meeting-notizen')} aria-invalid={!!name && !nameOk} onChange={(e) => setName(e.target.value.toLowerCase())} />
          {name && !nameOk && <span className="hint ai-field-error">{t('Nur a–z, 0–9 und einzelne Bindestriche; nicht am Anfang oder Ende.')}</span>}
          {editable && <span className="hint">{t('Im Chat rufst du ihn mit /{name} auf.', { name: name || 'name' })}</span>}
        </div>
        <div className="field">
          <label htmlFor="skill-desc">{t('Beschreibung')}</label>
          <textarea id="skill-desc" className="input" rows={2} value={description} readOnly={!editable} maxLength={1024} placeholder={t('Was der Skill tut und wann er passt – danach wählt die KI ihn aus.')} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="skill-body">{t('Anleitung (Markdown)')}</label>
          <textarea
            id="skill-body"
            className="input mono ai-skill-body"
            rows={10}
            value={loaded ? body : ''}
            readOnly={!editable || !loaded}
            aria-busy={loadState === 'loading'}
            placeholder={loadState === 'loading' ? t('Lädt …') : loadState === 'error' ? '' : t('Schritt für Schritt, was die KI tun soll. $ARGUMENTS steht für den Text nach /name.')}
            onChange={(e) => {
              bodyTouched.current = true;
              setBody(e.target.value);
            }}
          />
          {loadState === 'error' && (
            <span className="hint ai-field-error">
              {t('Die Anleitung konnte nicht geladen werden – Speichern ist erst danach möglich.')}{' '}
              <button className="link-btn" onClick={fetchDetail}>
                {t('Erneut versuchen')}
              </button>
            </span>
          )}
        </div>
        {skill && skill.files.length > 0 && (
          <div className="field">
            <label>{t('Dateien')}</label>
            <ul className="ai-skill-files">
              {skill.files.map((f) => (
                <li key={f.path}>
                  <button className="link" onClick={() => void view(f.path)}>
                    {f.path}
                  </button>
                  <span className="faint">{f.size < 1024 ? `${f.size} B` : `${Math.round(f.size / 1024)} KB`}</span>
                </li>
              ))}
            </ul>
            {viewing && (
              <div className="ai-skill-file-view">
                <div className="faint">{viewing.path}</div>
                <pre>{viewing.text ?? t('Keine Textdatei.')}</pre>
              </div>
            )}
          </div>
        )}
        {admin && <AccessFields what={t('den Skill')} access={access.access} users={access.users} groups={access.groups} onChange={(p) => setAccess((a) => ({ ...a, ...p }))} />}
      </div>
    </Modal>
  );
}
