import { z } from 'zod';

/**
 * MCP Apps (2.20, SEP-1865 "MCP Apps", spec version 2026-01-26): a tool of an MCP server may name a UI resource
 * (`_meta.ui.resourceUri` = `ui://…`). When the model calls such a tool, the server reads the resource (HTML, profile
 * `mcp-app`) and keeps it with the tool step; the chat shows it as an interactive card in the app sandbox. The view talks
 * to the chat over postMessage JSON-RPC (`ui/initialize`, `tools/call`, `ui/message` …, see McpAppView.tsx).
 */

/** The MIME type of a UI resource (other types are reserved by the spec). */
export const MCP_APP_MIME = 'text/html;profile=mcp-app';
/** Protocol version of the spec we implement. */
export const MCP_APP_PROTOCOL = '2026-01-26';

export const MCP_APP_LIMITS = {
  /** Bytes of the HTML of one UI resource. */
  html: 512 * 1024,
  /** Characters of the tool's arguments given to the view (JSON). */
  input: 32_000,
  /** Characters of the tool's result given to the view (JSON); bigger ones keep only shortened text. */
  result: 64_000,
  /** Characters of the model context a view may set (`ui/update-model-context`, JSON). */
  context: 4096,
  /** Characters of a message a view may send (`ui/message`). */
  message: 4000,
  /** Calls of tools by the views of one answer per minute. */
  callsPerMinute: 30,
  /** Entries of the admin's CSP allowlist. */
  allowlist: 100,
} as const;

export type McpAppVisibility = 'model' | 'app';

/** What a view got as the tool's result (an MCP `CallToolResult`, shortened when too big). */
export interface AiMcpAppResult {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
  /** The result was too big for the view: only shortened text is left. */
  truncated?: boolean;
}

/** Domains a view may reach (already checked against the admin's allowlist). */
export interface AiMcpAppCsp {
  connect: string[];
  resource: string[];
}

/** A UI resource shown with a tool step (`AiToolStep.app`). */
export interface AiMcpApp {
  /** The `ui://` address of the resource. */
  uri: string;
  html: string;
  /** The tool as the view gets it in `hostContext.toolInfo`. */
  tool: { name: string; title?: string; description?: string; inputSchema?: Record<string, unknown> };
  /** The tool's arguments (shortened to `MCP_APP_LIMITS.input`). */
  input: Record<string, unknown>;
  result: AiMcpAppResult | null;
  /** Allowed domains (declared by the resource and on the admin's allowlist). */
  csp?: AiMcpAppCsp;
  /** Declared domains that are not on the allowlist (the card says so). */
  blocked?: string[];
  /** Sealed by the server: the sandbox page builds its CSP from it (never from what the client says). */
  cspToken?: string;
  prefersBorder?: boolean;
}

/** What a view set with `ui/update-model-context` (by tool step id in `extra.mcpAppContext`). */
export interface AiMcpAppContext {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
  at: string;
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const ORIGIN_RE = new RegExp(`^https://(\\*\\.)?(${LABEL}(?:\\.${LABEL})+)(?::(\\d{1,5}))?$`);

/**
 * An entry of the CSP allowlist or a domain a resource declares, normalized (`https://host[:port]`, lower case, no
 * path), or null. Only https origins; a wildcard only as a leading `*.` before at least two labels (`https://*.example.com`).
 */
export function mcpAppOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase().replace(/\/$/, '');
  if (s.length > 253 + 16) return null;
  const m = ORIGIN_RE.exec(s);
  if (!m) return null;
  const [, star, host, port] = m;
  if (star && host.split('.').length < 2) return null;
  // Labels of digits only at the end ("1.2.3.4" is fine, "*.1.2" makes no sense as a wildcard).
  if (star && /^\d+(\.\d+)*$/.test(host)) return null;
  if (port !== undefined) {
    const n = Number(port);
    if (!n || n > 65535) return null;
    if (n === 443) return `https://${star ? '*.' : ''}${host}`;
  }
  return s;
}

/** Whether a declared origin is covered by the allowlist (exact, or a host under an allowed `*.` entry). */
export function mcpAppOriginAllowed(origin: string, allowlist: readonly string[]): boolean {
  const o = mcpAppOrigin(origin);
  if (!o) return false;
  for (const raw of allowlist) {
    const a = mcpAppOrigin(raw);
    if (!a) continue;
    if (a === o) return true;
    if (a.startsWith('https://*.') && !o.startsWith('https://*.')) {
      const [aHost, aPort] = a.slice('https://*.'.length).split(':');
      const [oHost, oPort] = o.slice('https://'.length).split(':');
      if (aPort === oPort && oHost.endsWith(`.${aHost}`)) return true;
    }
  }
  return false;
}

/** The declared domains of a resource (`_meta.ui.csp`), split into allowed and blocked ones. */
export function mcpAppCsp(declared: unknown, allowlist: readonly string[]): { csp: AiMcpAppCsp; blocked: string[] } {
  const d = (declared && typeof declared === 'object' ? declared : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 50).filter((x): x is string => typeof x === 'string') : []);
  const blocked = new Set<string>();
  const pick = (v: unknown) => {
    const out = new Set<string>();
    for (const raw of list(v)) {
      const o = mcpAppOrigin(raw);
      if (o && mcpAppOriginAllowed(o, allowlist)) out.add(o);
      else blocked.add(String(raw).slice(0, 200));
    }
    return [...out];
  };
  const csp = { connect: pick(d.connectDomains), resource: pick(d.resourceDomains) };
  // Nested frames and other base URIs are never allowed here (the spec lets a host be stricter).
  for (const raw of [...list(d.frameDomains), ...list(d.baseUriDomains)]) blocked.add(String(raw).slice(0, 200));
  return { csp, blocked: [...blocked] };
}

/** The CSP of the sandbox page of an MCP app: network-less unless allowed domains are given. */
export function mcpAppCspHeader(csp?: AiMcpAppCsp | null): string {
  const r = csp?.resource.length ? ` ${csp.resource.join(' ')}` : '';
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${r}`,
    `style-src 'unsafe-inline'${r}`,
    `img-src data: blob:${r}`,
    `font-src data:${r}`,
    `media-src data: blob:${r}`,
    `connect-src ${csp?.connect.length ? csp.connect.join(' ') : "'none'"}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    'frame-ancestors *',
    'sandbox allow-scripts',
  ].join('; ');
}

/** The UI resource a tool names (`_meta.ui.resourceUri`, or the deprecated flat `_meta["ui/resourceUri"]`). */
export function mcpAppResourceUri(meta: unknown): string | null {
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
  const ui = (m.ui && typeof m.ui === 'object' ? m.ui : {}) as Record<string, unknown>;
  const uri = typeof ui.resourceUri === 'string' ? ui.resourceUri : typeof m['ui/resourceUri'] === 'string' ? (m['ui/resourceUri'] as string) : null;
  return uri && /^ui:\/\/\S{1,1000}$/.test(uri) ? uri : null;
}

/** Who may call a tool (`_meta.ui.visibility`, default both). */
export function mcpAppVisibility(meta: unknown): McpAppVisibility[] {
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
  const ui = (m.ui && typeof m.ui === 'object' ? m.ui : {}) as Record<string, unknown>;
  if (!Array.isArray(ui.visibility)) return ['model', 'app'];
  return ui.visibility.filter((v): v is McpAppVisibility => v === 'model' || v === 'app');
}

/** The admin's allowlist: valid, normalized, without duplicates. */
export const mcpAppsAllowlistSchema = z
  .array(z.string().trim().max(300))
  .max(MCP_APP_LIMITS.allowlist)
  .superRefine((list, ctx) => {
    list.forEach((s, i) => {
      if (!mcpAppOrigin(s)) ctx.addIssue({ code: 'custom', path: [i], message: `Keine gültige https-Adresse: ${s.slice(0, 80)}` });
    });
  })
  .transform((list) => [...new Set(list.map((s) => mcpAppOrigin(s)!))]);

/** A view calls a tool of its server (`tools/call`); `approval` answers an approval card shown before. */
export const aiMcpAppToolSchema = z.object({
  name: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()).default({}),
  approval: z.object({ nonce: z.string().min(8).max(100), decision: z.enum(['allow', 'chat', 'always', 'deny']) }).optional(),
});

/** A view updates the model context (`ui/update-model-context`); null removes it. */
export const aiMcpAppContextSchema = z
  .object({ content: z.array(z.unknown()).max(20).optional(), structuredContent: z.record(z.string(), z.unknown()).optional() })
  .nullable()
  .refine((v) => v === null || JSON.stringify(v).length <= MCP_APP_LIMITS.context, { message: 'Der Kontext der App ist zu groß' });
