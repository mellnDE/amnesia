import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Sandbox } from '../src/services/ai/sandbox.js';

/**
 * T1-01 / S-130 (audit 2026-11-06, area 5): the sandbox runner owns the socket, every run gets a uid of its own and a
 * private folder. The container test needs Docker and the image (SANDBOX_DOCKER_TEST=1, image SANDBOX_IMAGE or
 * vault-sandbox:test); without it the configuration is checked statically and the runner locally (single-uid mode).
 */
const root = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

/** The `sandbox:` service block of a compose file (up to the next service or top-level key). */
function sandboxService(file: string): string {
  const text = read(file);
  const start = text.search(/^ {2}sandbox:\s*$/m);
  expect(start, `${file} has a sandbox service`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const end = rest.search(/^( {2}[a-z][\w-]*:\s*$|[a-z][\w-]*:)/m);
  return end < 0 ? rest : rest.slice(0, end);
}

describe('sandbox configuration (T1-01)', () => {
  it('the image starts the runner as root (it drops to a slot uid for every run)', () => {
    const docker = read('docker/sandbox/Dockerfile');
    expect(docker).toMatch(/^USER root$/m);
    expect(docker).not.toMatch(/^USER sandbox$/m);
    expect(docker).toMatch(/SANDBOX_UIDS=\d+(,\d+)+/);
  });

  for (const file of ['docker/unraid/docker-compose.yml', 'scripts/testserver/docker-compose.yml']) {
    it(`${file}: no network, read-only, no capabilities except CHOWN/SETUID/SETGID, no-new-privileges`, () => {
      const block = sandboxService(file);
      expect(block).toMatch(/network_mode: none/);
      expect(block).toMatch(/read_only: true/);
      expect(block).toMatch(/no-new-privileges:true/);
      expect(block).toMatch(/cap_drop:\s*(\[ALL\]|\n\s*- ALL)/);
      const added = /cap_add:\s*(?:\[([^\]]*)\]|((?:\n\s*- \w+)+))/.exec(block);
      expect(added).not.toBeNull();
      const caps = (added![1] ?? added![2]).split(/[\s,-]+/).filter(Boolean).sort();
      expect(caps).toEqual(['CHOWN', 'SETGID', 'SETUID']);
    });
  }
});

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

describe.skipIf(!python)('runner without root (tests, macOS)', () => {
  let runner: ChildProcess;
  let sb: Sandbox;
  let sock: string;
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsi-'));
    sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.join(root, 'docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    sb = new Sandbox(sock);
  });
  afterAll(() => runner?.kill());

  it('reports that it cannot isolate runs and still runs code', async () => {
    const health = await new Promise<any>((resolve, reject) =>
      http.get({ socketPath: sock, path: '/health' }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject),
    );
    expect(health).toMatchObject({ ok: true, isolation: 'none' });
    const r = await sb.run({ files: [{ path: 'scripts/x.py', data: Buffer.from('print(6 * 7)') }], script: 'scripts/x.py', args: [], stdin: '', timeoutMs: 20_000 });
    expect(r.stdout.trim()).toBe('42');
  });
});

const dockerImage = process.env.SANDBOX_IMAGE ?? 'vault-sandbox:test';
const docker = (() => {
  if (process.env.SANDBOX_DOCKER_TEST !== '1') return false;
  try {
    execFileSync('docker', ['image', 'inspect', dockerImage], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!docker)('runner in the container (SANDBOX_DOCKER_TEST=1)', () => {
  const name = `vsi-test-${process.pid}`;
  const volume = `${name}-sock`;
  const sh = (args: string[], input?: string) => execFileSync('docker', args, { input, encoding: 'utf8', timeout: 120_000 });
  /** Sends one run from inside the container (root client on the socket) and returns stdout of the script. */
  const runCode = (code: string) =>
    sh(
      ['exec', '-i', name, 'python3', '-c', CLIENT],
      JSON.stringify({ files: [{ path: 'scripts/x.py', data: Buffer.from(code).toString('base64') }], script: 'scripts/x.py', timeoutMs: 20_000 }),
    );
  const CLIENT = [
    'import http.client, json, socket, sys',
    'class C(http.client.HTTPConnection):',
    '    def connect(self):',
    '        self.sock = socket.socket(socket.AF_UNIX); self.sock.connect("/sandbox/run.sock")',
    'c = C("x"); body = sys.stdin.read()',
    'c.request("POST", "/run", body, {"Content-Type": "application/json"})',
    'r = json.loads(c.getresponse().read()); print(r.get("stdout", r))',
  ].join('\n');

  beforeAll(async () => {
    sh(['volume', 'create', volume]);
    // An old volume belonged to uid 10001 (before 2.24): the runner must take it over.
    sh(['run', '--rm', '-v', `${volume}:/sandbox`, '--entrypoint', 'chown', dockerImage, '10001:10001', '/sandbox']);
    sh([
      'run', '-d', '--name', name, '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=128m,mode=1777',
      '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--security-opt', 'no-new-privileges:true',
      '--pids-limit', '128', '-v', `${volume}:/sandbox`, dockerImage,
    ]);
    for (let i = 0; i < 50; i++) {
      if (sh(['logs', name]).includes('listening')) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 180_000);
  afterAll(() => {
    try {
      sh(['rm', '-f', name]);
      sh(['volume', 'rm', '-f', volume]);
    } catch {
      /* already gone */
    }
  });

  it('user code cannot delete, replace or bind the socket, nor write /tmp; it has no capabilities', () => {
    const out = runCode(
      [
        'import os, socket',
        'print("uid", os.getuid())',
        'for f in (lambda: os.unlink("/sandbox/run.sock"), lambda: os.rename("/sandbox/run.sock", "/sandbox/x"), lambda: socket.socket(socket.AF_UNIX).bind("/sandbox/b.sock"), lambda: open("/tmp/x", "w"), lambda: os.listdir("/tmp/vsb")):',
        '    try:\n        f(); print("ERLAUBT")\n    except OSError:\n        print("verboten")',
        'print([l.split()[1] for l in open("/proc/self/status") if l.startswith("CapEff")][0])',
      ].join('\n'),
    );
    expect(out).toMatch(/uid 2000\d/);
    expect(out).not.toContain('ERLAUBT');
    expect(out.match(/verboten/g)).toHaveLength(5);
    expect(out).toContain('0000000000000000');
    expect(sh(['exec', name, 'stat', '-c', '%u %a', '/sandbox', '/sandbox/run.sock']).trim().split('\n')).toEqual(['0 755', '0 666']);
  });

  it('concurrent runs have different uids and cannot read each other; leftovers are removed', async () => {
    const a = new Promise<string>((resolve) =>
      setTimeout(() => resolve(runCode('import os, time\nopen(os.environ["OUTPUT_DIR"] + "/g.txt", "w").write("KANARIE")\nopen("/dev/shm/k", "w").write("K")\nprint(os.getuid(), os.environ["OUTPUT_DIR"])\ntime.sleep(3)')), 0),
    );
    await new Promise((r) => setTimeout(r, 800));
    const b = runCode(
      [
        'import glob, os',
        'print("uid", os.getuid())',
        'print("treffer", glob.glob("/tmp/vsb/*/out/g.txt"))',
        'for p in [d for d in os.listdir("/proc") if d.isdigit()]:',
        '    try:',
        '        if os.stat("/proc/" + p).st_uid not in (0, os.getuid()): print("cwd", os.readlink("/proc/" + p + "/cwd"))',
        '    except OSError: print("verboten")',
        'try:\n    print(open("/dev/shm/k").read())\nexcept OSError:\n    print("shm verboten")',
      ].join('\n'),
    );
    const first = await a;
    const uidA = first.trim().split(' ')[0];
    expect(b).toContain('treffer []');
    expect(b).not.toContain('cwd /tmp/vsb');
    expect(b).not.toMatch(new RegExp(`uid ${uidA}\\b`));
    expect(b).toContain('shm verboten');
    // Nothing is left: no run folder, no shared-memory file, no process of a slot.
    expect(sh(['exec', name, 'sh', '-c', 'ls -A /tmp/vsb /dev/shm']).trim()).toBe('/dev/shm:\n\n/tmp/vsb:');
  }, 60_000);
});
