import { useState } from 'react';
import { GalaxyBackground } from '../components/GalaxyBackground';
import { Server, Trash2 } from 'lucide-react';
import { VaultApi, normalizeServerUrl } from '@vault/api-client';
import { loadProfiles, removeProfile, saveProfile, useProfile, type ServerProfile } from '../lib/connection';
import { Logo } from '../components/ui';

import { t } from '@vault/shared';

/** Native apps: choose the server by entering its address (IP or hostname, port 5141 by default). */
export function ConnectScreen({ error, onConnected }: { error: string | null; onConnected: () => void }) {
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(error);
  const [profiles, setProfiles] = useState<ServerProfile[]>(loadProfiles());

  async function connect(urlInput: string, existing?: ServerProfile) {
    setErr(null);
    let url: string;
    try {
      url = normalizeServerUrl(urlInput);
    } catch {
      setErr(t('Ungültige Adresse'));
      return;
    }
    if (!url) return;
    setBusy(true);
    try {
      const info = await new VaultApi({ baseUrl: url }).info();
      if (info.product !== 'vault-server') throw new Error(t('Kein Vault Server unter dieser Adresse'));
      const profile: ServerProfile = { url, serverName: info.serverName, token: existing?.token ?? null, username: existing?.username };
      saveProfile(profile);
      useProfile(profile);
      onConnected();
    } catch (e) {
      setErr(t('Verbindung zu {url} fehlgeschlagen: {message}', { url, message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen with-galaxy">
      <GalaxyBackground />
      <div className="card">
        <Logo />
        <h1>{t('Mit Server verbinden')}</h1>
        <p className="sub">{t('IP-Adresse oder Hostname deines Vault Servers (Standard-Port 5141).')}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void connect(address);
          }}
        >
          <div className="field">
            <label htmlFor="addr">{t('Serveradresse')}</label>
            <input id="addr" className="input" placeholder={t('192.168.1.10 oder https://notes.example.com')} value={address} onChange={(e) => setAddress(e.target.value)} autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" />
          </div>
          {err && <p className="error-text">{err}</p>}
          <button className="btn primary" style={{ width: '100%' }} disabled={busy || !address.trim()}>
            {busy ? t('Verbinde …') : t('Verbinden')}
          </button>
        </form>
        {profiles.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <div className="hint" style={{ marginBottom: 6 }}>
              {t('Zuletzt verwendet')}
            </div>
            {profiles.map((p) => (
              <div key={p.url} className="list-item">
                <Server size={16} className="faint" />
                <button className="btn ghost" style={{ flex: 1, justifyContent: 'flex-start' }} onClick={() => connect(p.url, p)}>
                  {p.serverName ?? p.url}
                  <span className="faint" style={{ fontSize: 12 }}>
                    {p.username ? `${p.username} · ` : ''}
                    {p.url}
                  </span>
                </button>
                <button
                  className="icon-btn"
                  aria-label={t('Entfernen')}
                  onClick={() => {
                    removeProfile(p.url);
                    setProfiles(loadProfiles());
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
