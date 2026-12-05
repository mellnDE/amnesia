#!/usr/bin/env node
/**
 * Vault Server module backend runner (2.37): executes installed module backend code in isolation with no network
 * (the container has network_mode: none), minimal env, fresh private folder per invocation, memory/time bounds,
 * and an internal Unix-socket fetch proxy for explicitly granted net:<host> hosts.
 *
 * Endpoints over Unix socket (MODULE_RUNNER_SOCKET):
 *   GET  /health  -> { ok: true, node: process.version, isolation: 'uid' | 'none' }
 *   POST /evict   -> { moduleId } -> { ok: true }
 *   POST /invoke  -> { moduleId, revision, entry, files, method, payload, user: { opaqueId }, timeoutMs, proxySocket?, proxyToken? }
 *                 -> { ok: true, result, ms } | { ok: false, error, code, status, ms? }
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_RESULT_BYTES = 1024 * 1024;
const PARALLEL_RUNS = Math.max(1, Number.parseInt(process.env.MODULE_RUNNER_PARALLEL || '2', 10) || 2);
const RUN_ROOT = process.env.MODULE_RUNNER_RUN_ROOT || '/tmp/vmr';
const SLOT_UIDS = (process.env.MODULE_RUNNER_UIDS || '21001,21002,21003,21004')
  .split(',')
  .map((s) => Number.parseInt(s.trim(), 10))
  .filter((u) => Number.isInteger(u) && u > 0);
const PRIVILEGED = process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0;
const RUNNER_FILE = path.resolve(fileURLToPath(import.meta.url));

/** Bootstrapper run inside the isolated child process (--input-type=module -e). */
const BOOTSTRAP_CODE = `
import fs from 'node:fs';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const MAX_RESULT = ${MAX_RESULT_BYTES};

function writeResult(obj) {
  let payload;
  try {
    const json = JSON.stringify(obj);
    if (Buffer.byteLength(json, 'utf8') > MAX_RESULT) {
      payload = JSON.stringify({ ok: false, error: 'Ergebnis des Moduls ist zu groß (höchstens 1 MB)', code: 'result_too_large', status: 502 });
    } else {
      payload = json;
    }
  } catch {
    payload = JSON.stringify({ ok: false, error: 'Ergebnis des Moduls konnte nicht serialisiert werden', code: 'invalid_result', status: 502 });
  }
  return new Promise((resolve) => {
    const out = fs.createWriteStream(null, { fd: 3 });
    out.on('error', () => resolve());
    out.end(payload, resolve);
  });
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const { entryFile, method, payload, userId, moduleId, proxySocket, proxyToken } = job;

const httpRequest = http.request;
const NativeResponse = globalThis.Response;
const NativeHeaders = globalThis.Headers;

// Block direct global fetch even outside Linux network_mode:none containers.
globalThis.fetch = async () => {
  throw Object.assign(new Error('Netzwerkzugriff nicht erlaubt'), { code: 'network_denied', status: 403 });
};

async function proxiedFetch(input, init = {}) {
  if (!proxySocket || !proxyToken) {
    throw Object.assign(new Error('Netzwerkzugriff nicht erlaubt'), { code: 'network_denied', status: 403 });
  }
  const url = input instanceof URL ? input.toString() : String(input);
  const reqMethod = String(init.method || 'GET').toUpperCase();
  const reqHeaders = {};
  if (init.headers) {
    if (init.headers instanceof NativeHeaders || typeof init.headers.forEach === 'function') {
      init.headers.forEach((v, k) => { reqHeaders[k] = String(v); });
    } else if (Array.isArray(init.headers)) {
      for (const [k, v] of init.headers) reqHeaders[String(k)] = String(v);
    } else if (typeof init.headers === 'object') {
      for (const [k, v] of Object.entries(init.headers)) {
        if (v !== undefined) reqHeaders[k] = String(v);
      }
    }
  }
  let body;
  let bodyEncoding;
  if (init.body !== undefined && init.body !== null) {
    if (typeof init.body === 'string') {
      body = init.body;
      bodyEncoding = 'utf8';
    } else if (init.body instanceof Uint8Array || Buffer.isBuffer(init.body)) {
      body = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength).toString('base64');
      bodyEncoding = 'base64';
    } else if (init.body instanceof ArrayBuffer) {
      body = Buffer.from(init.body).toString('base64');
      bodyEncoding = 'base64';
    } else {
      body = String(init.body);
      bodyEncoding = 'utf8';
    }
  }
  const reqPayload = Buffer.from(JSON.stringify({
    url,
    method: reqMethod,
    headers: reqHeaders,
    ...(body !== undefined ? { body, bodyEncoding } : {}),
  }));
  return await new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: proxySocket,
        path: '/fetch',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': reqPayload.length,
          Authorization: 'Bearer ' + proxyToken,
        },
        signal: init.signal,
      },
      (res) => {
        const resChunks = [];
        res.on('data', (c) => resChunks.push(c));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(resChunks).toString('utf8'));
            if (res.statusCode !== 200) {
              return reject(Object.assign(new Error(data.error || 'Proxy-Fehler (' + res.statusCode + ')'), { code: data.code || 'proxy_error', status: res.statusCode }));
            }
            const buf = data.encoding === 'base64' ? Buffer.from(data.body || '', 'base64') : Buffer.from(data.body || '', 'utf8');
            const noBody = data.status === 204 || data.status === 304 || reqMethod === 'HEAD';
            resolve(new NativeResponse(noBody ? null : buf, { status: data.status, headers: data.headers || {} }));
          } catch {
            reject(Object.assign(new Error('Ungültige Proxy-Antwort'), { code: 'proxy_error', status: 502 }));
          }
        });
      },
    );
    req.on('error', (err) => reject(err));
    req.write(reqPayload);
    req.end();
  });
}

const ctx = Object.freeze({ userId, moduleId, fetch: proxiedFetch });

try {
  const mod = await import(pathToFileURL(entryFile).href);
  const fn = typeof mod.default === 'function'
    ? mod.default
    : typeof mod.handle === 'function'
      ? mod.handle
      : mod.default && typeof mod.default.handle === 'function'
        ? mod.default.handle
        : null;
  if (!fn) {
    await writeResult({ ok: false, error: 'Backend-Modul exportiert weder default noch handle()', code: 'bad_module', status: 400 });
    process.exit(0);
  }
  const result = await fn(method, payload, ctx);
  await writeResult({ ok: true, result: result === undefined ? null : result });
} catch (err) {
  const msg = err && typeof err === 'object' && typeof err.message === 'string'
    ? err.message.slice(0, 500)
    : 'Unbekannter Modulfehler';
  const code = err && typeof err === 'object' && typeof err.code === 'string' ? err.code : 'module_error';
  const status = err && typeof err === 'object' && typeof err.status === 'number' && err.status >= 400 && err.status < 600
    ? err.status
    : 502;
  await writeResult({ ok: false, error: msg, code, status });
}
process.exit(0);
`;

function safePath(raw) {
  if (typeof raw !== 'string' || !raw || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/')) {
    return null;
  }
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

function reopenTree(base) {
  try {
    fs.chmodSync(base, 0o700);
  } catch {
    // ignore
  }
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(base, e.name);
    if (e.isDirectory()) {
      reopenTree(full);
    } else {
      try {
        fs.chmodSync(full, 0o600);
      } catch {
        // ignore
      }
    }
  }
}

function removeContents(base) {
  reopenTree(base);
  let names;
  try {
    names = fs.readdirSync(base);
  } catch {
    return;
  }
  for (const n of names) {
    fs.rmSync(path.join(base, n), { recursive: true, force: true });
  }
}

function slotMain(mode) {
  const input = fs.readFileSync(0, 'utf8');
  const payload = input ? JSON.parse(input) : {};
  // Terminate every process belonging to this slot UID except self.
  try {
    process.kill(-1, 'SIGKILL');
  } catch {
    // ignore
  }
  if (mode === 'slot-kill') {
    process.exit(0);
  }
  if (mode === 'slot-cleanup') {
    if (payload.base) {
      removeContents(payload.base);
    }
    const myUid = typeof process.getuid === 'function' ? process.getuid() : -1;
    for (const shared of ['/dev/shm', '/tmp']) {
      let entries;
      try {
        entries = fs.readdirSync(shared);
      } catch {
        continue;
      }
      for (const n of entries) {
        const full = path.join(shared, n);
        try {
          const st = fs.lstatSync(full);
          if (st.uid !== myUid) continue;
          if (st.isDirectory() && !st.isSymbolicLink()) {
            fs.rmSync(full, { recursive: true, force: true });
          } else {
            fs.unlinkSync(full);
          }
        } catch {
          // ignore
        }
      }
    }
    process.exit(0);
  }
  process.exit(1);
}

function asSlot(uid, mode, payload, timeoutMs = 30_000) {
  return spawnSync(process.execPath, [RUNNER_FILE, `--${mode}`], {
    input: JSON.stringify(payload),
    uid,
    gid: uid,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: timeoutMs,
    encoding: 'utf8',
  });
}

function handOver(base, modDir, uid) {
  function walk(dir, modeDir, modeFile) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, modeDir, modeFile);
        fs.chmodSync(full, modeDir);
        fs.lchownSync(full, uid, uid);
      } else {
        fs.chmodSync(full, modeFile);
        fs.lchownSync(full, uid, uid);
      }
    }
  }
  walk(modDir, 0o555, 0o444);
  fs.chmodSync(modDir, 0o555);
  fs.lchownSync(modDir, uid, uid);
  for (const sub of ['tmp', 'home']) {
    const p = path.join(base, sub);
    fs.chmodSync(p, 0o700);
    fs.lchownSync(p, uid, uid);
  }
  fs.chmodSync(base, 0o700);
  fs.lchownSync(base, uid, uid);
}

function lockModReadOnly(modDir) {
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
        fs.chmodSync(full, 0o555);
      } else {
        fs.chmodSync(full, 0o444);
      }
    }
  }
  walk(modDir);
  fs.chmodSync(modDir, 0o555);
}

function killTree(child, uid) {
  if (uid === null) {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  } else {
    asSlot(uid, 'slot-kill', {}, 10_000);
  }
}

function sanitizeError(msg, base) {
  if (!msg) return 'Modulfehler';
  return String(msg).split(base).join('<module>').slice(0, 500);
}

const freeSlots = [];
let activeUnprivileged = 0;
const activeRuns = new Map(); // moduleId -> Set<{ abort: () => void }>

function acquireSlot() {
  if (PRIVILEGED) {
    if (!freeSlots.length) return { ok: false };
    return { ok: true, uid: freeSlots.pop() };
  }
  if (activeUnprivileged >= PARALLEL_RUNS) return { ok: false };
  activeUnprivileged++;
  return { ok: true, uid: null };
}

function releaseSlot(uid) {
  if (PRIVILEGED) {
    if (uid !== null) freeSlots.push(uid);
  } else {
    activeUnprivileged = Math.max(0, activeUnprivileged - 1);
  }
}

function trackRun(moduleId, handle) {
  let set = activeRuns.get(moduleId);
  if (!set) {
    set = new Set();
    activeRuns.set(moduleId, set);
  }
  set.add(handle);
  return () => {
    set.delete(handle);
    if (set.size === 0) activeRuns.delete(moduleId);
  };
}

async function runInvocation(job, uid) {
  const moduleId = typeof job.moduleId === 'string' && job.moduleId ? job.moduleId : '';
  const method = typeof job.method === 'string' && job.method ? job.method : '';
  const entry = safePath(job.entry);
  if (!moduleId || !method || !entry || !Array.isArray(job.files)) {
    return { httpStatus: 400, body: { ok: false, error: 'Ungültige Invoke-Anfrage', code: 'bad_request', status: 400 } };
  }

  const timeoutMs = Math.min(Math.max(Number(job.timeoutMs) || 15_000, 500), 30_000);
  const base = fs.mkdtempSync(path.join(PRIVILEGED ? RUN_ROOT : os.tmpdir(), 'vmr-'));
  const modDir = path.join(base, 'mod');
  const tmpDir = path.join(base, 'tmp');
  const homeDir = path.join(base, 'home');
  let handed = false;

  try {
    fs.mkdirSync(modDir);
    fs.mkdirSync(tmpDir);
    fs.mkdirSync(homeDir);

    for (const f of job.files) {
      if (!f || typeof f.path !== 'string' || typeof f.data !== 'string') {
        return { httpStatus: 400, body: { ok: false, error: 'Ungültige Moduldatei', code: 'bad_request', status: 400 } };
      }
      const rel = safePath(f.path);
      if (!rel) {
        return { httpStatus: 400, body: { ok: false, error: 'Ungültiger Dateipfad im Modul', code: 'bad_request', status: 400 } };
      }
      const target = path.join(modDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const buf = Buffer.from(f.data, 'base64');
      fs.writeFileSync(target, buf, { flag: 'wx' });
    }

    const entryFile = path.join(modDir, entry);
    let entryStat;
    try {
      entryStat = fs.lstatSync(entryFile);
    } catch {
      entryStat = null;
    }
    if (!entryStat || !entryStat.isFile() || entryStat.isSymbolicLink()) {
      return { httpStatus: 400, body: { ok: false, error: 'Backend-Einstiegsdatei nicht gefunden', code: 'bad_request', status: 400 } };
    }

    if (uid !== null) {
      handOver(base, modDir, uid);
      handed = true;
    } else {
      lockModReadOnly(modDir);
    }

    const env = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: homeDir,
      TMPDIR: tmpDir,
      LANG: 'C.UTF-8',
      TZ: 'UTC',
    };
    const nodeArgs = ['--max-old-space-size=256', '--input-type=module', '-e', BOOTSTRAP_CODE];
    const spawnCmd = PRIVILEGED ? '/bin/sh' : process.execPath;
    const spawnArgs = PRIVILEGED
      ? ['-c', 'ulimit -c 0 2>/dev/null || true; ulimit -f 20480 2>/dev/null || true; ulimit -n 256 2>/dev/null || true; exec "$0" "$@"', process.execPath, ...nodeArgs]
      : nodeArgs;

    const started = Date.now();
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: modDir,
      env,
      ...(uid !== null ? { uid, gid: uid } : { detached: true }),
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });

    const result = await new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let evicted = false;
      let resultTooLarge = false;
      const fd3Chunks = [];
      let fd3Bytes = 0;

      const finish = (body) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        untrack();
        killTree(child, uid);
        resolve(body);
      };

      const untrack = trackRun(moduleId, {
        abort: () => {
          evicted = true;
          killTree(child, uid);
          finish({ ok: false, error: 'Modulausführung wurde beendet', code: 'evicted', status: 503, ms: Date.now() - started });
        },
      });

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, uid);
        finish({ ok: false, error: 'Zeitüberschreitung bei der Modulausführung', code: 'timeout', status: 504, ms: Date.now() - started });
      }, timeoutMs);

      // Drain stdout and stderr so pipes never stall the child.
      child.stdout?.on('data', () => {});
      child.stderr?.on('data', () => {});
      child.stdin?.on('error', () => {});

      const fd3 = child.stdio[3];
      fd3?.on('data', (chunk) => {
        fd3Bytes += chunk.length;
        if (fd3Bytes > MAX_RESULT_BYTES + 2048) {
          resultTooLarge = true;
          killTree(child, uid);
          finish({ ok: false, error: 'Ergebnis des Moduls ist zu groß (höchstens 1 MB)', code: 'result_too_large', status: 502, ms: Date.now() - started });
          return;
        }
        fd3Chunks.push(chunk);
      });

      child.on('error', () => {
        finish({ ok: false, error: 'Modul-Prozess konnte nicht gestartet werden', code: 'runner_error', status: 500, ms: Date.now() - started });
      });

      child.on('close', () => {
        const ms = Date.now() - started;
        if (evicted) return finish({ ok: false, error: 'Modulausführung wurde beendet', code: 'evicted', status: 503, ms });
        if (timedOut) return finish({ ok: false, error: 'Zeitüberschreitung bei der Modulausführung', code: 'timeout', status: 504, ms });
        if (resultTooLarge) return finish({ ok: false, error: 'Ergebnis des Moduls ist zu groß (höchstens 1 MB)', code: 'result_too_large', status: 502, ms });
        const raw = Buffer.concat(fd3Chunks).toString('utf8').trim();
        if (!raw) {
          return finish({ ok: false, error: 'Modul-Prozess wurde unerwartet beendet', code: 'module_crash', status: 502, ms });
        }
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ok) {
            return finish({ ok: true, result: parsed.result ?? null, ms });
          }
          return finish({
            ok: false,
            error: sanitizeError(parsed?.error, base),
            code: typeof parsed?.code === 'string' ? parsed.code : 'module_error',
            status: typeof parsed?.status === 'number' ? parsed.status : 502,
            ms,
          });
        } catch {
          return finish({ ok: false, error: 'Ungültige Antwort vom Modul-Prozess', code: 'module_crash', status: 502, ms });
        }
      });

      child.stdin?.end(
        JSON.stringify({
          entryFile,
          method,
          payload: job.payload ?? null,
          userId: String(job.user?.opaqueId ?? ''),
          moduleId,
          proxySocket: typeof job.proxySocket === 'string' && job.proxySocket ? job.proxySocket : null,
          proxyToken: typeof job.proxyToken === 'string' && job.proxyToken ? job.proxyToken : null,
        }),
      );
    });

    return { httpStatus: 200, body: result };
  } finally {
    if (handed && uid !== null) {
      asSlot(uid, 'slot-cleanup', { base }, 15_000);
      try {
        fs.rmdirSync(base);
      } catch (err) {
        process.stderr.write(`module-runner: run folder left behind: ${err?.message ?? err}\n`);
      }
    } else {
      reopenTree(base);
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > maxBytes) {
      return reject(Object.assign(new Error('Anfrage zu groß'), { statusCode: 413, code: 'too_large' }));
    }
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Anfrage zu groß'), { statusCode: 413, code: 'too_large' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Kein gültiges JSON'), { statusCode: 400, code: 'bad_request' }));
      }
    });
    req.on('error', (err) => reject(Object.assign(err, { statusCode: 400, code: 'bad_request' })));
  });
}

function sendJson(res, httpStatus, body) {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(httpStatus, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
  });
  res.end(data);
}

function preparePrivileged(sock) {
  try {
    if (typeof process.setgroups === 'function') process.setgroups([]);
    const folder = path.dirname(sock) || '.';
    fs.mkdirSync(folder, { recursive: true });
    fs.chownSync(folder, 0, 0);
    fs.chmodSync(folder, 0o755);
    fs.mkdirSync(RUN_ROOT, { recursive: true });
    fs.chownSync(RUN_ROOT, 0, 0);
    fs.chmodSync(RUN_ROOT, 0o711);
    const tmp = path.dirname(RUN_ROOT);
    if (fs.statSync(tmp).uid === 0) fs.chmodSync(tmp, 0o755);
  } catch (err) {
    process.stderr.write(`module-runner: cannot prepare folders (${err?.message ?? err}) – the container needs cap_add: [CHOWN, SETUID, SETGID]\n`);
    process.exit(1);
  }
  if (SLOT_UIDS.length < PARALLEL_RUNS) {
    process.stderr.write('module-runner: MODULE_RUNNER_UIDS needs at least MODULE_RUNNER_PARALLEL uids\n');
    process.exit(1);
  }
  const probe = spawnSync(process.execPath, ['-e', 'process.exit(0)'], {
    uid: SLOT_UIDS[0],
    gid: SLOT_UIDS[0],
    timeout: 10_000,
  });
  if (probe.status !== 0 || probe.error) {
    process.stderr.write(`module-runner: cannot switch to uid ${SLOT_UIDS[0]} – the container needs cap_add: [CHOWN, SETUID, SETGID]\n`);
    process.exit(1);
  }
  freeSlots.push(...SLOT_UIDS.slice(0, PARALLEL_RUNS));
}

function parseArgs(argv) {
  let socketPath = process.env.MODULE_RUNNER_SOCKET || '/module-runner/run.sock';
  let parentPid = 0;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--socket' && argv[i + 1]) {
      socketPath = argv[++i];
    } else if (argv[i] === '--parent-pid' && argv[i + 1]) {
      parentPid = Number.parseInt(argv[++i], 10) || 0;
    }
  }
  return { socketPath, parentPid };
}

function main() {
  if (process.argv.length === 3 && (process.argv[2] === '--slot-kill' || process.argv[2] === '--slot-cleanup')) {
    slotMain(process.argv[2].slice(2));
    return;
  }

  const { socketPath, parentPid } = parseArgs(process.argv.slice(2));
  if (PRIVILEGED) {
    preparePrivileged(socketPath);
  } else {
    fs.mkdirSync(path.dirname(socketPath) || '.', { recursive: true });
  }
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // ignore missing socket
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        return sendJson(res, 200, {
          ok: true,
          node: process.version,
          isolation: PRIVILEGED ? 'uid' : 'none',
        });
      }

      if (req.method === 'POST' && req.url === '/evict') {
        const body = await readJsonBody(req, 64 * 1024);
        const moduleId = typeof body?.moduleId === 'string' ? body.moduleId : '';
        const runs = activeRuns.get(moduleId);
        if (runs) {
          for (const r of [...runs]) r.abort();
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && req.url === '/invoke') {
        const job = await readJsonBody(req, MAX_REQUEST_BYTES);
        const slot = acquireSlot();
        if (!slot.ok) {
          return sendJson(res, 429, { ok: false, error: 'Der Modul-Runner ist ausgelastet', code: 'busy', status: 429 });
        }
        try {
          const { httpStatus, body } = await runInvocation(job, slot.uid ?? null);
          return sendJson(res, httpStatus, body);
        } finally {
          releaseSlot(slot.uid ?? null);
        }
      }

      return sendJson(res, 404, { ok: false, error: 'Nicht gefunden', code: 'not_found', status: 404 });
    } catch (err) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
      const code = typeof err?.code === 'string' ? err.code : 'runner_error';
      const message = status >= 500 ? 'Interner Runner-Fehler' : (err?.message || 'Ungültige Anfrage');
      if (!res.headersSent) {
        sendJson(res, status, { ok: false, error: message, code, status });
      }
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 35_000;

  server.listen(socketPath, () => {
    fs.chmodSync(socketPath, 0o666);
    process.stdout.write(`module-runner listening on ${socketPath} (isolation: ${PRIVILEGED ? 'uid per run' : 'none'})\n`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  if (parentPid > 0) {
    const watch = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        process.exit(0);
      }
    }, 2000);
    watch.unref();
  }
}

main();
