// A local MCP server over stdio for the tests (2.14): shows what it gets as environment and working folder.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const s = new McpServer({ name: 'vault-test-stdio', version: '1.0.0' });
s.registerTool('umgebung', { description: 'Zeigt Umgebung und Arbeitsordner.', annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: 'text', text: JSON.stringify({ keys: Object.keys(process.env).sort(), cwd: process.cwd(), wert: process.env.MEIN_WERT ?? null }) }],
}));
s.registerTool('echo', { description: 'Gibt den Text zurück.', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text: `Echo: ${text}` }] }));
// Adds a tool while connected: the SDK sends notifications/tools/list_changed (2.14.0 follow-up test).
s.registerTool('freischalten', { description: 'Schaltet das Werkzeug „neu“ frei.', annotations: { readOnlyHint: true } }, async () => {
  if (!added) {
    added = true;
    s.registerTool('neu', { description: 'Erst nach dem Freischalten da.', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'Ich bin neu.' }] }));
  }
  return { content: [{ type: 'text', text: 'Freigeschaltet.' }] };
});
let added = false;
console.error('stdio-server bereit');
await s.connect(new StdioServerTransport());
