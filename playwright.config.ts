import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

// E2E tests run against the production build (npm run build) on a separate port and data directory.
// E2E_PORT lets several shards run side by side, each with its own server, data directory and sandbox (scripts/e2e-parallel.sh).
const PORT = Number(process.env.E2E_PORT) || 5199;
const dataDir = path.join(os.tmpdir(), `vault-e2e-${process.pid}`);
// The sandbox for scripts of skills (2.14) runs alongside, like the container on Unraid (a short socket path: Unix limit).
const sandboxSocket = path.join(os.tmpdir(), `vsb-e2e-${process.pid}.sock`);
const moduleRunnerSocket = path.join(os.tmpdir(), `vmr-e2e-${process.pid}.sock`);
const moduleProxySocket = path.join(os.tmpdir(), `vmp-e2e-${process.pid}.sock`);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Uses the locally installed Google Chrome (no browser download needed).
    channel: process.env.PW_CHANNEL ?? 'chrome',
    acceptDownloads: true,
    // The interface language follows the browser ("Automatisch"); the suite checks the German texts.
    locale: 'de-DE',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `rm -rf "${dataDir}" && (python3 docker/sandbox/runner.py --socket "${sandboxSocket}" --parent-pid $$ > /dev/null 2>&1 &) && (node docker/module-runner/runner.mjs --socket "${moduleRunnerSocket}" --parent-pid $$ > /dev/null 2>&1 &) && node apps/server/dist/server.js`,
    url: `http://localhost:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    // The suite logs in the same users many times within minutes.
    env: { PORT: String(PORT), DATA_DIR: dataDir, LOG_LEVEL: 'warn', STORE_DEBOUNCE_MS: '300', LOGIN_RATE_LIMIT: '100', AI_MOCK: '1', AI_CHATGPT_AUTH_URL: `http://127.0.0.1:${PORT}/api/v1/_test/chatgpt`, AI_CLAUDE_CODE_REGISTRY: `http://127.0.0.1:${PORT}/api/v1/_test/npm`, AI_CLAUDE_SHARE_ALL: '1', AI_ANTIGRAVITY_RELEASES: `http://127.0.0.1:${PORT}/api/v1/_test/agy`, AI_ANTIGRAVITY_SHARE_ALL: '1', SANDBOX_SOCKET: sandboxSocket, MODULE_RUNNER_SOCKET: moduleRunnerSocket, MODULE_PROXY_SOCKET: moduleProxySocket, TESSERACT_BIN: path.resolve('e2e/fixtures/fake-tesseract.sh') },
    timeout: 30_000,
  },
});
