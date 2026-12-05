import crypto from 'node:crypto';
import { CHATGPT_REDIRECT_URI } from '@vault/shared';
import { ProviderError } from './providers.js';

/**
 * "Sign in with ChatGPT" (OpenAI, open-source flow, developers.openai.com/siwc): authorization code with
 * PKCE. The first sign-in registers this server dynamically (`dynamic_agent_client`) and OpenAI hands out a
 * client id ("oaiapp_…") in the callback, which is kept and used from then on. OpenAI only redirects to a
 * loopback address, which the server cannot receive – the admin pastes the address the browser ends up on.
 * Access tokens live one hour, refresh tokens 30 days and rotate on every refresh.
 */

export const CHATGPT_SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';
const DYNAMIC_CLIENT = 'dynamic_agent_client';
const AGENT_NAME = 'Vault Server';
/** A pending sign-in is valid this long. */
const PENDING_MS = 15 * 60_000;
/** Refresh this long before the access token runs out. */
export const REFRESH_MARGIN_MS = 5 * 60_000;

export interface ChatgptTokens {
  accessToken: string;
  refreshToken: string;
  /** ms since epoch */
  expiresAt: number;
  idToken: string | null;
  scope: string;
}

export interface ChatgptSignIn {
  tokens: ChatgptTokens;
  clientId: string;
  email: string;
  sub: string;
}

/** Terminal refresh errors: the sign-in is gone, the admin has to sign in again. */
const TERMINAL = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused', 'invalid_client']);

const b64url = (buf: Buffer) => buf.toString('base64url');

/** Payload of a JWT without checking the signature (only for access tokens received over TLS). */
export function jwtPayload(token: string | null | undefined): Record<string, any> | null {
  if (!token) return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

const JWKS_TTL_MS = 60 * 60_000;
const CLOCK_SKEW_SEC = 60;

/** The address pasted by the admin (or just its query string) → code, state, issued client id, error. */
export function parseCallback(input: string): { code: string | null; state: string | null; clientId: string | null; error: string | null } {
  const raw = input.trim();
  let params: URLSearchParams;
  try {
    params = new URL(raw).searchParams;
  } catch {
    params = new URLSearchParams(raw.replace(/^[^?]*\?/, ''));
  }
  let clientId = params.get('client_id');
  if (!clientId || clientId === DYNAMIC_CLIENT) clientId = [...params.values()].find((v) => /^oaiapp_/.test(v)) ?? null;
  const error = params.get('error');
  return { code: params.get('code'), state: params.get('state'), clientId, error: error ? [error, params.get('error_description')].filter(Boolean).join(': ') : null };
}

export class ChatgptOAuth {
  private pending = new Map<string, { connectionId: string; userId: string | null; verifier: string; nonce: string; at: number }>();
  private jwks: { keys: Record<string, unknown>[]; at: number } | null = null;

  constructor(
    /** https://auth.openai.com (overridable for tests). */
    private authBase: string,
    /** Stable id of this server towards OpenAI (ext_agent_host_id). */
    private hostId: () => string,
  ) {}

  private get base() {
    return this.authBase.replace(/\/+$/, '');
  }

  private get tokenUrl() {
    return `${this.base}/api/accounts/oauth/token`;
  }

  private get revokeUrl() {
    return `${this.base}/api/accounts/oauth/revoke`;
  }

  private get jwksUrl() {
    return `${this.base}/.well-known/jwks.json`;
  }

  /** Address to open for the sign-in. `clientId`: the one issued earlier (else this server registers). */
  start(connectionId: string, clientId: string | null, opts?: { forceConsent?: boolean; userId?: string | null }): { url: string; state: string } {
    const now = Date.now();
    for (const [k, p] of this.pending) if (now - p.at > PENDING_MS) this.pending.delete(k);
    const verifier = b64url(crypto.randomBytes(48));
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    this.pending.set(state, { connectionId, userId: opts?.userId ?? null, verifier, nonce, at: now });
    const q = new URLSearchParams({
      client_id: clientId ?? DYNAMIC_CLIENT,
      response_type: 'code',
      redirect_uri: CHATGPT_REDIRECT_URI,
      scope: CHATGPT_SCOPES,
      resource: CHATGPT_RESOURCE,
      state,
      nonce,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      ext_agent_host_id: this.hostId(),
    });
    if (!clientId) q.set('agent_name_hint', AGENT_NAME);
    if (opts?.forceConsent) q.set('prompt', 'consent');
    return { url: `${this.base}/api/accounts/authorize?${q}`, state };
  }

  /** Finishes the sign-in with the pasted address: exchanges the code for tokens and verifies the ID token. */
  async complete(
    connectionId: string,
    callbackUrl: string,
    knownClientId: string | null,
    opts?: { expectedSub?: string; expectedUserId?: string | null; onClientId?: (clientId: string) => void },
  ): Promise<ChatgptSignIn> {
    const cb = parseCallback(callbackUrl);
    if (cb.error) throw new ProviderError(`Anmeldung abgelehnt: ${cb.error}`);
    if (!cb.code || !cb.state) throw new ProviderError('Die Adresse enthält keinen Anmelde-Code. Bitte die vollständige Adresse aus der Adresszeile einfügen.');
    const p = this.pending.get(cb.state);
    if (!p || p.connectionId !== connectionId || (opts?.expectedUserId !== undefined && p.userId !== opts.expectedUserId) || Date.now() - p.at > PENDING_MS)
      throw new ProviderError('Die Anmeldung ist abgelaufen oder gehört zu einem anderen Versuch. Bitte neu starten.');
    const clientId = cb.clientId ?? knownClientId;
    if (!clientId) throw new ProviderError('Die Adresse enthält keine Client-ID von OpenAI. Bitte die vollständige Adresse einfügen.');
    this.pending.delete(cb.state);
    // Persist newly issued client id before token exchange so a failed code exchange does not orphan it.
    if (cb.clientId) opts?.onClientId?.(cb.clientId);
    const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: cb.code, code_verifier: p.verifier, redirect_uri: CHATGPT_REDIRECT_URI, resource: CHATGPT_RESOURCE });
    const tokens = await this.tokenRequest(body);
    if (!tokens.scope.split(/\s+/).includes('chatgpt.tokens.use.direct'))
      throw new ProviderError('ChatGPT hat die Nutzung des Abos nicht freigegeben (Plus oder Pro nötig, Freigabe in der Anmeldung bestätigen).');
    const id = await this.verifyIdToken(tokens.idToken, clientId, p.nonce, opts?.expectedSub);
    const access = jwtPayload(tokens.accessToken);
    return { tokens, clientId, email: typeof id.email === 'string' ? id.email : '', sub: String(id.sub ?? access?.sub ?? '') };
  }

  /** Best-effort revocation of a refresh token on sign-out (ignores non-fatal errors). */
  async revoke(clientId: string, refreshToken: string): Promise<void> {
    if (!clientId || !refreshToken) return;
    try {
      await fetch(this.revokeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // Best effort: local sign-out must always succeed even if OpenAI is unreachable.
    }
  }

  /** New access token (and the replacement refresh token). Terminal errors are marked with code "reauth". */
  async refresh(clientId: string, refreshToken: string): Promise<ChatgptTokens> {
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource: CHATGPT_RESOURCE });
    try {
      return await this.tokenRequest(body, refreshToken);
    } catch (e) {
      if (e instanceof ProviderError && e.code && TERMINAL.has(e.code)) {
        throw Object.assign(new ProviderError('Die ChatGPT-Anmeldung ist abgelaufen. Ein Admin muss sich neu anmelden.', 401, 'reauth'), { cause: e });
      }
      throw e;
    }
  }

  private async fetchJwks(force = false): Promise<Record<string, unknown>[]> {
    if (!force && this.jwks && Date.now() - this.jwks.at < JWKS_TTL_MS) return this.jwks.keys;
    let res: Response;
    try {
      res = await fetch(this.jwksUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw new ProviderError(`OpenAI-Schlüssel nicht erreichbar: ${(e as Error).message}`);
    }
    if (!res.ok) throw new ProviderError(`OpenAI-Schlüssel nicht verfügbar (HTTP ${res.status}).`);
    let j: any;
    try {
      j = await res.json();
    } catch {
      throw new ProviderError('Ungültige JWKS-Antwort von OpenAI.');
    }
    if (!Array.isArray(j?.keys)) throw new ProviderError('Ungültige JWKS-Antwort von OpenAI.');
    this.jwks = { keys: j.keys, at: Date.now() };
    return this.jwks.keys;
  }

  private async findJwk(kid: string | undefined): Promise<Record<string, unknown>> {
    const match = (keys: Record<string, unknown>[]) =>
      keys.find((k) => {
        if (k.kty !== 'RSA') return false;
        if (k.use && k.use !== 'sig') return false;
        if (k.alg && k.alg !== 'RS256') return false;
        return kid ? k.kid === kid : true;
      });
    let key = match(await this.fetchJwks(false));
    if (!key && kid) key = match(await this.fetchJwks(true));
    if (!key) throw new ProviderError('Unbekannter Signaturschlüssel im ID-Token von OpenAI.');
    return key;
  }

  private async verifyIdToken(idToken: string | null, clientId: string, expectedNonce: string, expectedSub?: string): Promise<Record<string, any>> {
    if (!idToken) throw new ProviderError('OpenAI hat kein ID-Token geliefert.');
    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some((x) => !x)) throw new ProviderError('Ungültiges ID-Token von OpenAI.');
    const [headerB64, payloadB64, sigB64] = parts;
    let header: Record<string, any>;
    let payload: Record<string, any>;
    try {
      header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new ProviderError('Ungültiges ID-Token von OpenAI.');
    }
    if (!header || typeof header !== 'object' || header.alg !== 'RS256') throw new ProviderError('Nicht unterstützter Signaturalgorithmus im ID-Token von OpenAI.');
    if (header.typ !== undefined && !/^jwt$/i.test(String(header.typ))) throw new ProviderError('Ungültiger Token-Typ im ID-Token von OpenAI.');
    const jwk = await this.findJwk(typeof header.kid === 'string' ? header.kid : undefined);
    let verified = false;
    try {
      const publicKey = crypto.createPublicKey({ key: jwk as crypto.webcrypto.JsonWebKey, format: 'jwk' });
      verified = crypto.verify('RSA-SHA256', Buffer.from(`${headerB64}.${payloadB64}`), publicKey, Buffer.from(sigB64, 'base64url'));
    } catch {
      verified = false;
    }
    if (!verified) throw new ProviderError('Ungültige Signatur des ID-Tokens von OpenAI.');
    const validIss = this.base.startsWith('https://auth.openai.com') ? [this.base, 'https://auth.openai.com'] : [this.base];
    if (typeof payload.iss !== 'string' || !validIss.includes(payload.iss.replace(/\/+$/, ''))) {
      throw new ProviderError('Ungültige Antwort von OpenAI (iss).');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp + CLOCK_SKEW_SEC < nowSec) {
      throw new ProviderError('Das ID-Token von OpenAI ist abgelaufen.');
    }
    const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === 'string' ? [payload.aud] : [];
    if (!audList.includes(clientId) && payload.azp !== clientId) {
      throw new ProviderError('Ungültige Antwort von OpenAI (aud).');
    }
    if (payload.nonce !== expectedNonce) {
      throw new ProviderError('Ungültige Antwort von OpenAI (nonce).');
    }
    if (expectedSub && payload.sub !== expectedSub) {
      throw new ProviderError('Die Anmeldung gehört zu einem anderen ChatGPT-Konto. Bitte nutze „Anderes Konto“ zum Wechseln.');
    }
    return payload;
  }

  private async tokenRequest(body: URLSearchParams, previousRefresh?: string): Promise<ChatgptTokens> {
    let res: Response;
    try {
      res = await fetch(this.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      throw new ProviderError(`OpenAI nicht erreichbar: ${(e as Error).message}`);
    }
    const text = await res.text();
    let j: any = {};
    try {
      j = JSON.parse(text);
    } catch {
      // not JSON
    }
    if (!res.ok) {
      const code = typeof j.error === 'string' ? j.error : j.error?.code;
      throw new ProviderError(`OpenAI: ${j.error_description ?? j.error?.message ?? code ?? `HTTP ${res.status}`}`, res.status, code);
    }
    if (!j.access_token) throw new ProviderError('OpenAI hat kein Zugriffstoken geliefert.');
    return {
      accessToken: j.access_token,
      refreshToken: j.refresh_token ?? previousRefresh ?? '',
      expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000,
      idToken: j.id_token ?? null,
      scope: typeof j.scope === 'string' ? j.scope : (jwtPayload(j.access_token)?.scope ?? ''),
    };
  }
}

/** Text for chat users and the admin for ChatGPT plan errors (codes of the Responses API). */
export function chatgptErrorText(code: string | undefined): string | null {
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
    case 'subscription_sharing_v2_usage_limit_exceeded':
      return 'Das Nutzungslimit des ChatGPT-Abos ist erreicht. Den Stand zeigt chatgpt.com/settings/usage.';
    case 'subscription_sharing_user_not_eligible':
    case 'subscription_sharing_v2_user_not_eligible':
      return 'Dieses ChatGPT-Konto darf sein Abo hier nicht nutzen (Plus oder Pro nötig).';
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return 'ChatGPT ist gerade nicht verfügbar. Bitte gleich noch einmal versuchen.';
    case 'subscription_sharing_invalid_user':
    case 'subscription_sharing_v2_invalid_user':
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
    case 'invalid_token':
    case 'invalid_api_key':
    case 'reauth':
      return 'Die ChatGPT-Anmeldung ist nicht mehr gültig. Ein Admin muss sich neu anmelden.';
    case 'subscription_sharing_unsupported_capability':
    case 'subscription_sharing_route_not_supported':
      return 'Diese Anfrage unterstützt das ChatGPT-Abo nicht (z. B. das Modell oder ein Anhang).';
    case 'model_not_found':
      return 'Dieses Modell ist nicht verfügbar oder wird vom Abo nicht unterstützt.';
    default:
      return null;
  }
}
