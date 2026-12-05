import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aiMcpAppContextSchema, aiMcpAppToolSchema, mcpAppCsp, mcpAppCspHeader, type UserDTO } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { familyAllowed } from '../services/ai/tool-policy.js';
import { badRequest, forbidden } from '../errors.js';
import { McpAuthNeeded } from '../services/ai/mcp.js';
import { APP_SANDBOX_SHIMS } from './app-sandbox.js';

type CallParams = { Params: { id: string; callId: string } };

/**
 * Bootstrap of the sandbox page of an MCP app (2.20): waits for the view's HTML from the chat and writes it as this
 * very document (`document.write`), so the view runs as the page it was built as (module scripts, its own <head>).
 * The shims of the mini apps (S-72) go first; the CSP of the response stays the document's CSP. The view then talks
 * to the chat directly with `window.parent.postMessage` (JSON-RPC of the spec); the chat checks every message comes
 * from this frame.
 */
function bootstrap(): string {
  const shim = `<script>(function(){['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(k){try{delete window[k];window[k]=undefined;}catch(e){}});})();${APP_SANDBOX_SHIMS}</script>`;
  // As a JS string inside a <script>: no "</" may end it early.
  const shimLiteral = JSON.stringify(shim).replace(/<\//g, '<\\/');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>
(function () {
  var shim = ${shimLiteral};
  function inject(html) {
    var head = /<head(\\s[^>]*)?>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + shim + html.slice(head.index + head[0].length);
    var top = /<html(\\s[^>]*)?>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
    if (top) return html.slice(0, top.index + top[0].length) + shim + html.slice(top.index + top[0].length);
    return shim + html;
  }
  function on(e) {
    if (e.source !== parent) return;
    var m = e.data || {};
    if (m.type !== 'vault-mcp-load' || typeof m.html !== 'string') return;
    window.removeEventListener('message', on);
    document.open();
    document.write(inject(m.html));
    document.close();
  }
  window.addEventListener('message', on);
  parent.postMessage({ type: 'vault-mcp-ready' }, '*');
})();
</script></body></html>`;
}

/**
 * MCP Apps (2.20): the sandbox page of the views and what a view may ask the server for. The CSP of the page is built
 * here only from the domains sealed by the server when it read the resource (`cspToken`), checked again against the
 * admin's allowlist as it is now; without a token (or a broken one) the page has no network at all.
 */
export async function aiMcpAppRoutes(api: FastifyInstance, s: Services) {
  const { ai } = s;
  const page = bootstrap();

  api.get<{ Querystring: { t?: string } }>('/ai/mcp-app-sandbox', async (req, reply) => {
    const settings = ai.settings().mcp;
    let csp = null;
    const token = typeof req.query.t === 'string' && req.query.t.length <= 8000 ? req.query.t : '';
    if (token && settings.enabled && settings.appsEnabled) {
      const sealed = ai.mcp.openCspToken(token);
      if (sealed) csp = mcpAppCsp({ connectDomains: sealed.connect, resourceDomains: sealed.resource }, settings.appsCspAllowlist).csp;
    }
    return reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', mcpAppCspHeader(csp))
      .header('Cache-Control', 'no-store')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .send(page);
  });

  const requireApps = (req: FastifyRequest): UserDTO => {
    const user = requireCan(req, 'ai.use');
    const st = ai.settings();
    if (!st.enabled) throw forbidden('Ask AI ist deaktiviert');
    if (!st.mcp.enabled || !st.mcp.appsEnabled) throw forbidden('MCP-Apps sind abgeschaltet');
    // Family "MCP" of the user's groups (2.25, R3-AV04): a view of an older answer calls no tools without it.
    if (!familyAllowed(s.db, user.id, 'mcp')) throw forbidden('MCP-Server sind für deine Gruppen nicht freigegeben');
    return user;
  };

  // `tools/call` of a view: only tools of its own server, with the usual approval (see McpAppHost).
  api.post<CallParams>('/ai/messages/:id/mcp-app/:callId/tool', async (req) => {
    const user = requireApps(req);
    const input = parse(aiMcpAppToolSchema, req.body);
    const ctl = new AbortController();
    req.raw.on('close', () => {
      if (!req.raw.complete) ctl.abort();
    });
    try {
      return await ai.mcpApps.callTool(user, req.params.id, req.params.callId, input, ctl.signal);
    } catch (e) {
      if (e instanceof McpAuthNeeded) throw badRequest(e.message);
      throw e;
    }
  });

  // `ui/update-model-context` of a view (null removes it).
  api.put<CallParams>('/ai/messages/:id/mcp-app/:callId/context', async (req) => {
    const user = requireApps(req);
    const value = parse(aiMcpAppContextSchema, (req.body as { context?: unknown } | null)?.context ?? null);
    return { mcpAppContext: ai.mcpApps.setContext(user, req.params.id, req.params.callId, value) };
  });
}
