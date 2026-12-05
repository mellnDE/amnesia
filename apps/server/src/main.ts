import { buildApp } from './app.js';
import { runCli } from './cli.js';
import { loadConfig } from './config.js';

if (!(await runCli(process.argv.slice(2)))) {
  const config = loadConfig();
  const { app, close } = await buildApp(config);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`Vault Server läuft auf http://${config.host}:${config.port} (Daten: ${config.dataDir})`);
  // Test switches must never run unnoticed in production (unauthenticated /_test routes, shared Claude plan).
  if (config.ai.mockProvider) console.warn('WARNUNG: AI_MOCK=1 ist gesetzt – Testrouten unter /api/v1/_test sind ohne Anmeldung erreichbar. Nur für Tests!');
  if (config.ai.claudeShareAll) console.warn('WARNUNG: AI_CLAUDE_SHARE_ALL=1 ist gesetzt – Claude-Abos können für alle freigegeben werden. Nur für Tests!');
  if (config.ai.antigravityShareAll) console.warn('WARNUNG: AI_ANTIGRAVITY_SHARE_ALL=1 ist gesetzt – Gemini-Abos können für alle freigegeben werden. Nur für Tests!');
  if (config.ai.chatgptShareAll) console.warn('WARNUNG: AI_CHATGPT_SHARE_ALL=1 ist gesetzt – ChatGPT-Abos können für alle freigegeben werden. Nur für Tests!');

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      app.log.info(`${signal} empfangen, speichere Dokumente …`);
      try {
        await close();
      } finally {
        process.exit(0);
      }
    });
  }
}
