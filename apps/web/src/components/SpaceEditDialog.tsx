import { useEffect, useId, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { can, t, type AiFolderDTO, type HomeSpace } from '@vault/shared';
import { api } from '../lib/connection';
import { useAiAvailable } from '../lib/ai';
import { settingsNow, updateSettings } from '../lib/settings';
import { confirmDeleteSpace, createSpace, spaceDisplayName, updateSpace } from '../lib/spaces';
import { useApp } from '../lib/store';
import { Modal } from './ui';
import { Segmented, ToggleSetting } from './settings-ui';
import { IconPicker } from './IconPicker';
import { QUICK_ICONS, VAULT_ICON_COMPONENTS, VaultIcon } from './VaultIcon';

/**
 * Creating or changing a space (2.34): name, symbol, search visibility, where its search looks and which AI folder its
 * questions go to. `space` null: a new one.
 */
export function SpaceEditDialog({
  space,
  onClose,
  onDone,
}: {
  space: HomeSpace | null;
  onClose: () => void;
  onDone?: (action: 'created' | 'updated' | 'deleted', spaceId?: string) => void;
}) {
  const isDefault = space?.id === 'default';
  const initialName = space ? spaceDisplayName(space) : '';
  const user = useApp((s) => s.user);
  const [name, setName] = useState(initialName);
  const [icon, setIcon] = useState(space?.icon || 'layout-grid');
  const [showSearch, setShowSearch] = useState(space?.layout.showSearch ?? true);
  const [searchScope, setSearchScope] = useState<HomeSpace['searchScope']>(space?.searchScope ?? 'space');
  const [aiFolderId, setAiFolderId] = useState(space?.aiFolderId ?? '');
  const [folders, setFolders] = useState<AiFolderDTO[] | null>(null);
  const [picker, setPicker] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const aiOn = useAiAvailable() && can(user, 'ai.use');
  const ids = { name: useId(), error: useId(), icon: useId(), folder: useId() };

  useEffect(() => {
    if (!aiOn || isDefault) return;
    let live = true;
    api.aiChats({ limit: 1 }).then(
      (r) => live && setFolders(r.folders),
      () => live && setFolders([]),
    );
    return () => {
      live = false;
    };
  }, [aiOn, isDefault]);

  const dirty =
    name !== initialName ||
    icon !== (space?.icon || 'layout-grid') ||
    (!isDefault &&
      (showSearch !== (space?.layout.showSearch ?? true) ||
        searchScope !== (space?.searchScope ?? 'space') ||
        aiFolderId !== (space?.aiFolderId ?? '')));

  const submit = () => {
    if (!name.trim()) {
      setNameError(t('Bitte einen Namen eingeben.'));
      nameRef.current?.focus();
      return;
    }
    // A folder that is gone (deleted, no longer shared) is not kept.
    const folder = folders && !folders.some((f) => f.id === aiFolderId) ? '' : aiFolderId;
    const trimmed = name.trim().slice(0, 40);
    const savedName = isDefault && space?.name === 'Startseite' && trimmed === initialName ? 'Startseite' : trimmed;
    const fields = { name: savedName, icon, searchScope, aiFolderId: folder };
    if (space) {
      if (isDefault) {
        updateSpace(space.id, { name: savedName, icon });
      } else {
        const nextSpaces = settingsNow().home.spaces.map((s) =>
          s.id === space.id ? { ...s, ...fields, layout: { ...s.layout, showSearch } } : s,
        );
        updateSettings({ home: { spaces: nextSpaces as any } });
      }
      onDone?.('updated', space.id);
    } else {
      const prevIds = new Set(settingsNow().home.spaces.map((s) => s.id));
      createSpace(fields);
      const created = settingsNow().home.spaces.find((s) => !prevIds.has(s.id));
      if (created && !showSearch) {
        const nextSpaces = settingsNow().home.spaces.map((s) =>
          s.id === created.id ? { ...s, layout: { ...s.layout, showSearch } } : s,
        );
        updateSettings({ home: { spaces: nextSpaces as any } });
      }
      onDone?.('created', created?.id);
    }
    onClose();
  };
  const remove = async () => {
    if (space && !isDefault && (await confirmDeleteSpace(space))) {
      onDone?.('deleted', space.id);
      onClose();
    }
  };
  const quick = [...QUICK_ICONS, ...(QUICK_ICONS.includes(icon) ? [] : [icon])];

  return (
    <Modal
      title={space ? t('Space bearbeiten') : t('Neuer Space')}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          {space && !isDefault && (
            <button type="button" className="btn danger solid space-edit-delete" onClick={() => void remove()}>
              {t('Löschen')}
            </button>
          )}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button type="button" className="btn primary" onClick={submit}>
            {space ? t('Speichern') : t('Erstellen')}
          </button>
        </>
      }
    >
      <form
        className="modal-body space-edit"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="field">
          <label htmlFor={ids.name}>{t('Name')}</label>
          <input
            ref={nameRef}
            id={ids.name}
            className="input"
            value={name}
            maxLength={40}
            autoFocus
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? ids.error : undefined}
            placeholder={t('z. B. Studium, Arbeit, Fokus')}
            onChange={(e) => {
              setName(e.target.value);
              if (nameError) setNameError(null);
            }}
          />
          {nameError && (
            <span id={ids.error} className="error-text" role="alert">
              {nameError}
            </span>
          )}
        </div>
        <div className="field">
          <span id={ids.icon} className="field-label">
            {t('Symbol')}
          </span>
          <div className="icon-picker" role="group" aria-labelledby={ids.icon}>
            {quick.map((id) => {
              const label = VAULT_ICON_COMPONENTS[id]?.label ?? (id === 'layout-grid' ? t('Space') : id);
              return (
                <button
                  key={id}
                  type="button"
                  className={`icon-picker-item ${icon === id ? 'active' : ''}`}
                  aria-pressed={icon === id}
                  title={label}
                  aria-label={label}
                  onClick={() => setIcon(id)}
                >
                  <VaultIcon id={id} size={18} />
                </button>
              );
            })}
            <button type="button" className="icon-picker-item icon-picker-more" title={t('Weitere Symbole …')} aria-label={t('Weitere Symbole')} onClick={() => setPicker(true)}>
              <Ellipsis size={18} />
            </button>
          </div>
        </div>
        {!isDefault && (
          <ToggleSetting
            name={t('Suche anzeigen')}
            desc={t('Zeigt das Suchfeld auf dieser Space-Seite. Tastenkürzel öffnen die Suche weiterhin jederzeit.')}
            checked={showSearch}
            onChange={setShowSearch}
          />
        )}
        {!isDefault && (
          <div className="field">
            <span className="field-label">{t('Suche in diesem Space')}</span>
            <Segmented
              label={t('Suche in diesem Space')}
              value={searchScope}
              onChange={setSearchScope}
              options={[
                { value: 'space', label: t('Nur Vaults dieses Spaces') },
                { value: 'all', label: t('Alles') },
              ]}
            />
          </div>
        )}
        {!isDefault && aiOn && (
          <div className="field">
            <label htmlFor={ids.folder}>{t('KI-Ordner für Fragen aus diesem Space')}</label>
            <select id={ids.folder} className="input" value={aiFolderId} disabled={folders === null} onChange={(e) => setAiFolderId(e.target.value)}>
              <option value="">{t('Kein Ordner')}</option>
              {(folders ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
              {folders && aiFolderId && !folders.some((f) => f.id === aiFolderId) && <option value={aiFolderId}>{t('Ordner nicht mehr vorhanden')}</option>}
            </select>
          </div>
        )}
        <button type="submit" hidden />
      </form>
      {picker && (
        <IconPicker
          value={icon}
          onClose={() => setPicker(false)}
          onPick={(id) => {
            setIcon(id);
            setPicker(false);
          }}
        />
      )}
    </Modal>
  );
}
