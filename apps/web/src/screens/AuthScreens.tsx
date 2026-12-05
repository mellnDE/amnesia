import { useEffect, useState } from 'react';
import { GalaxyBackground } from '../components/GalaxyBackground';
import type { InviteInfo } from '@vault/shared';
import { api, clearCurrentProfile, currentProfile, isRemoteMode, saveProfile, useProfile } from '../lib/connection';
import { Logo } from '../components/ui';
import { fillNodes } from '../components/fill-nodes';
import { useApp } from '../lib/store';
import { navigate } from '../lib/router';

import { t } from '@vault/shared';
import { signOut } from '../lib/sign-out';

function rememberToken(token: string, username: string) {
  // Native apps authenticate with a bearer token; browsers use the httpOnly cookie instead.
  if (!isRemoteMode()) return;
  const p = currentProfile();
  if (!p) return;
  const next = { ...p, token, username };
  saveProfile(next);
  useProfile(next);
}

export function SetupScreen({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== password2) return setError(t('Passwörter stimmen nicht überein'));
    setBusy(true);
    try {
      const r = await api.setup(username, password, displayName || undefined);
      rememberToken(r.token, r.user.username);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen with-galaxy">
      <form className="card" onSubmit={submit}>
        <Logo />
        <h1>{t('Willkommen 👋')}</h1>
        <p className="sub">{t('Lege das Administrator-Konto für diesen Server an.')}</p>
        <div className="field">
          <label htmlFor="su">{t('Benutzername')}</label>
          <input id="su" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoCapitalize="none" autoComplete="username" />
        </div>
        <div className="field">
          <label htmlFor="sd">{t('Anzeigename (optional)')}</label>
          <input id="sd" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="sp">{t('Passwort')}</label>
          <input id="sp" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <span className="hint">{t('Mindestens 8 Zeichen.')}</span>
        </div>
        <div className="field">
          <label htmlFor="sp2">{t('Passwort wiederholen')}</label>
          <input id="sp2" className="input" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" />
        </div>
        {error && <p className="error-text">{error}</p>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy || !username || !password}>
          {t('Server einrichten')}
        </button>
      </form>
      <GalaxyBackground />
    </div>
  );
}

/** Registration through an invite link (#/invite/<token>). */
export function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const user = useApp((s) => s.user);
  const [invite, setInvite] = useState<InviteInfo | null | 'error'>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.inviteInfo(token).then(setInvite, () => setInvite('error'));
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== password2) return setError(t('Passwörter stimmen nicht überein'));
    setBusy(true);
    try {
      const r = await api.acceptInvite(token, { username, password, displayName: displayName || undefined });
      rememberToken(r.token, r.user.username);
      navigate({ name: 'home' }, true);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const goHome = () => {
    navigate({ name: 'home' }, true);
    onDone();
  };

  if (invite === null) return <div className="center-screen faint">{t('Einladung wird geladen …')}</div>;
  if (invite === 'error' || !invite.valid)
    return (
      <div className="center-screen with-galaxy">
        <div className="card">
          <Logo />
          <h1>{t('Einladung ungültig')}</h1>
          <p className="sub">{t('Diese Einladung ist abgelaufen oder ungültig. Bitte frage nach einem neuen Link.')}</p>
          <button className="btn primary" style={{ width: '100%' }} onClick={goHome}>
            {user ? t('Zur Startseite') : t('Zur Anmeldung')}
          </button>
        </div>
        <GalaxyBackground />
      </div>
    );
  if (user)
    return (
      <div className="center-screen with-galaxy">
        <div className="card">
          <Logo />
          <h1>{t('Bereits angemeldet')}</h1>
          <p className="sub">
            {fillNodes(t('Du bist als {name} angemeldet. Um mit dieser Einladung ein neues Konto anzulegen, melde dich zuerst ab.'), { name: <strong>{user.displayName}</strong> })}
          </p>
          <button
            className="btn primary"
            style={{ width: '100%' }}
            onClick={() => void signOut()}
          >
            {t('Abmelden und registrieren')}
          </button>
          <button className="btn ghost" style={{ width: '100%', marginTop: 8 }} onClick={goHome}>
            {t('Zur Startseite')}
          </button>
        </div>
        <GalaxyBackground />
      </div>
    );
  return (
    <div className="center-screen with-galaxy">
      <form className="card" onSubmit={submit}>
        <Logo />
        <h1>{t('Konto erstellen')}</h1>
        <p className="sub">
          {fillNodes(t('Du wurdest zu {server} eingeladen.'), { server: <strong>{invite.serverName}</strong> })}
          {invite.vaults.length > 0 && <> {fillNodes(t('Danach hast du Zugriff auf {vaults}.'), { vaults: invite.vaults.map((v, i) => <span key={i}>{i > 0 && ', '}<strong>{v}</strong></span>) })}</>}
        </p>
        <div className="field">
          <label htmlFor="iu">{t('Benutzername')}</label>
          <input id="iu" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoCapitalize="none" autoComplete="username" />
          <span className="hint">{t('Buchstaben, Ziffern, „.“, „_“ und „-“.')}</span>
        </div>
        <div className="field">
          <label htmlFor="id">{t('Anzeigename (optional)')}</label>
          <input id="id" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="name" />
        </div>
        <div className="field">
          <label htmlFor="ip">{t('Passwort')}</label>
          <input id="ip" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <span className="hint">{t('Mindestens 8 Zeichen.')}</span>
        </div>
        <div className="field">
          <label htmlFor="ip2">{t('Passwort wiederholen')}</label>
          <input id="ip2" className="input" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" />
        </div>
        {error && <p className="error-text">{error}</p>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy || !username || !password}>
          {busy ? t('Konto wird erstellt …') : t('Konto erstellen')}
        </button>
        <button type="button" className="btn ghost" style={{ width: '100%', marginTop: 8 }} onClick={goHome}>
          {t('Ich habe schon ein Konto')}
        </button>
      </form>
      <GalaxyBackground />
    </div>
  );
}

export function LoginScreen({ serverName, onDone }: { serverName: string; onDone: () => void }) {
  const showName = useApp((s) => s.info?.showNameOnLogin ?? true);
  const [username, setUsername] = useState(currentProfile()?.username ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api.login(username, password, isRemoteMode() ? deviceName() : undefined);
      rememberToken(r.token, r.user.username);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen with-galaxy">
      <form className="card" onSubmit={submit}>
        <Logo customHeight={72} />
        <h1>{t('Anmelden')}</h1>
        <p className="sub">
          {showName && (
            <>
              {fillNodes(t('bei {server}'), { server: <strong>{serverName}</strong> })}
            </>
          )}
          {isRemoteMode() && (
            <span className="faint">
              {showName && ' · '}
              {api.baseUrl}
            </span>
          )}
        </p>
        <div className="field">
          <label htmlFor="lu">{t('Benutzername')}</label>
          <input id="lu" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus={!username} autoCapitalize="none" autoComplete="username" />
        </div>
        <div className="field">
          <label htmlFor="lp">{t('Passwort')}</label>
          <input id="lp" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={!!username} autoComplete="current-password" />
        </div>
        {error && <p className="error-text">{error}</p>}
        <button className="btn primary" style={{ width: '100%' }} disabled={busy || !username || !password}>
          {busy ? t('Anmelden …') : t('Anmelden')}
        </button>
        {isRemoteMode() && (
          <button
            type="button"
            className="btn ghost"
            style={{ width: '100%', marginTop: 8 }}
            onClick={() => {
              clearCurrentProfile();
              useProfile(null);
              onDone();
            }}
          >
            {t('Anderen Server wählen')}
          </button>
        )}
      </form>
      <GalaxyBackground />
    </div>
  );
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  return `App (${os})`;
}
