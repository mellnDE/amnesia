#!/usr/bin/env python3
"""
Vault Server sandbox (2.14): runs the scripts of Ask AI skills, one fresh folder per run, no network (the container
has none), as an unprivileged user with time, memory, process and file limits. The server talks to it over a Unix
socket in a volume both containers share (no network, no Docker socket).

  POST /run    {"files": [{"path": "scripts/x.py", "data": "<base64>"}], "script": "scripts/x.py",
                "args": ["…"], "stdin": "…", "timeoutMs": 60000}
           →   {"exitCode": 0, "timedOut": false, "stdout": "…", "stderr": "…",
                "outputs": [{"path": "bericht.pdf", "size": 1234, "data": "<base64>"}]}
  GET  /health → {"ok": true, "python": "3.12.…", "tools": ["python3", "bash", …], "features": ["workspace", "inputs"],
                "packages": ["pandas", …]}

Code runs of the model (2.14.0 follow-up) add two optional fields:
  "inputs":    [{"path": "umsatz.csv", "data": "<base64>"}]  – the chat's files, read-only, as ./dateien/ in the folder
  "workspace": [{"path": "tabelle.csv", "data": "<base64>"}] – the chat's folder from earlier runs, written into
               $OUTPUT_DIR first; then every file of the folder comes back with "changed" (new or different)

The skill's files lie read-only under $SKILL_DIR; the script runs in $OUTPUT_DIR (writable, empty), and whatever it
leaves there comes back as outputs. Only standard library: the image needs nothing else to start.

Isolation (2.24, T1-01): in the container the runner starts as root – with only CAP_SETUID, CAP_SETGID and CAP_CHOWN –
and owns the socket folder and the socket. Every run gets a uid of its own slot (SANDBOX_UIDS, one per parallel run)
and a private folder (mode 0700) below a root-owned, non-listable /tmp/vsb. User code can neither replace or delete
the socket nor see the folder of a concurrent run; everything a run leaves behind (processes, files in /dev/shm) is
removed by a helper with the slot's uid. Without root (tests on macOS, or an image started with another user) the
runner keeps the old single-uid mode.
"""
import argparse
import base64
import hashlib
import json
import os
import queue
import resource
import shutil
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler

MAX_REQUEST = 40 * 1024 * 1024
MAX_STREAM = 100_000
MAX_OUTPUTS = 20
MAX_OUTPUT_BYTES = 20 * 1024 * 1024
MAX_WORKSPACE_FILES = 100
INPUT_LINK = 'dateien'
MEMORY = int(os.environ.get('SANDBOX_MEMORY_MB', '1024')) * 1024 * 1024
FILE_SIZE = 50 * 1024 * 1024
PARALLEL_RUNS = max(1, int(os.environ.get('SANDBOX_PARALLEL', '2')))
PARALLEL = threading.BoundedSemaphore(PARALLEL_RUNS)
RUNNER = os.path.abspath(__file__)
# One uid per parallel run; none of them owns anything outside its own run folder.
SLOT_UIDS = [int(u) for u in os.environ.get('SANDBOX_UIDS', '20001,20002,20003,20004').split(',') if u.strip()]
RUN_ROOT = os.environ.get('SANDBOX_RUN_ROOT', '/tmp/vsb')
PRIVILEGED = sys.platform.startswith('linux') and os.geteuid() == 0
SLOTS = queue.Queue()
INTERPRETERS = {'.py': ['python3'], '.sh': ['bash'], '.bash': ['bash'], '.js': ['node'], '.mjs': ['node'], '.rb': ['ruby'], '.pl': ['perl']}


def safe_path(raw):
    """A path inside the run folder, or None (no '..', not absolute)."""
    parts = [p for p in str(raw).replace('\\', '/').split('/') if p not in ('', '.')]
    if not parts or any(p == '..' or '\0' in p for p in parts) or str(raw).startswith('/'):
        return None
    return '/'.join(parts)


def write_files(root, files):
    """Writes base64 files below root (unsafe paths are skipped); returns {relative path: sha256}."""
    written = {}
    for f in files:
        rel = safe_path(f.get('path', ''))
        if not rel:
            continue
        target = os.path.join(root, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        data = base64.b64decode(f.get('data', ''))
        with open(target, 'wb') as fh:
            fh.write(data)
        written[rel] = hashlib.sha256(data).hexdigest()
    return written


def installed_packages():
    try:
        from importlib import metadata
        return sorted({(d.metadata['Name'] or '').lower() for d in metadata.distributions()} - {''})[:300]
    except Exception:
        return []


PACKAGES = None  # filled on the first /health (the helper modes do not need it)


def limits():
    """Applied in the child before exec: CPU, memory, file size, processes (not on macOS: there the limit counts all
    processes of the user, and the tests run there)."""
    caps = [(resource.RLIMIT_CPU, 300), (resource.RLIMIT_FSIZE, FILE_SIZE), (resource.RLIMIT_AS, MEMORY), (resource.RLIMIT_CORE, 0)]
    if sys.platform.startswith('linux'):
        caps.append((resource.RLIMIT_NPROC, 64))
    for res, value in caps:
        try:
            resource.setrlimit(res, (value, value))
        except (ValueError, OSError):
            pass  # not every system knows every limit (macOS in the tests)


def dropper(uid, cwd=None):
    """Runs in the child before exec: the slot's uid (no groups, no capabilities left), private umask, limits."""
    def fn():
        os.setgroups([])
        os.setgid(uid)
        os.setuid(uid)
        os.umask(0o077)
        if cwd:
            os.chdir(cwd)  # after setuid: the run folder is not accessible to root without CAP_DAC_OVERRIDE
        limits()
    return fn


def hand_over(base, uid):
    """Gives the prepared run folder to the slot's uid: nobody else (another slot, not even root) can read it then."""
    for root, dirs, names in os.walk(base, topdown=False):
        for n in names + dirs:
            os.lchown(os.path.join(root, n), uid, uid)
    os.chmod(base, 0o700)
    os.lchown(base, uid, uid)


def as_slot(uid, mode, payload, timeout=120):
    """Runs this file with --<mode> as the slot's uid (kill leftovers, collect outputs, clean up)."""
    return subprocess.run([sys.executable, '-I', RUNNER, '--' + mode], input=json.dumps(payload).encode(), capture_output=True,
                          env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8'}, preexec_fn=dropper(uid), timeout=timeout)


def kill_tree(proc, uid):
    if uid is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
    else:
        # Root has no CAP_KILL: the slot's uid ends all of its own processes (also those that left the session).
        try:
            as_slot(uid, 'kill', {}, timeout=20)
        except subprocess.SubprocessError:
            pass


def gather(out, before, cap):
    """Files of the run folder: new and changed first; (outputs, truncated)."""
    found = []
    for root, dirs, names in os.walk(out):
        dirs[:] = [d for d in dirs if not os.path.islink(os.path.join(root, d))]
        for n in sorted(names):
            full = os.path.join(root, n)
            if not os.path.isfile(full) or os.path.islink(full):
                continue
            rel = os.path.relpath(full, out)
            try:
                with open(full, 'rb') as fh:
                    data = fh.read()
            except OSError:
                continue
            changed = before is None or before.get(rel) != hashlib.sha256(data).hexdigest()
            found.append((rel, data, changed))
    # New and changed files first: they must come back even when the folder is too big for the answer.
    found.sort(key=lambda f: (not f[2], f[0]))
    outputs, total, truncated = [], 0, False
    for rel, data, changed in found:
        if len(outputs) >= cap or total + len(data) > MAX_OUTPUT_BYTES:
            truncated = True
            continue
        total += len(data)
        item = {'path': rel, 'size': len(data), 'data': base64.b64encode(data).decode()}
        if before is not None:
            item['changed'] = changed
        outputs.append(item)
    return outputs, truncated


def reopen(base):
    """The run may have taken permissions from its own folders: give them back (owner only) before reading/removing."""
    try:
        os.chmod(base, 0o700)
    except OSError:
        pass
    for root, dirs, _names in os.walk(base):
        for d in dirs:
            full = os.path.join(root, d)
            if not os.path.islink(full):
                try:
                    os.chmod(full, 0o700)
                except OSError:
                    pass


def remove_contents(base):
    reopen(base)
    for n in os.listdir(base):
        full = os.path.join(base, n)
        if os.path.isdir(full) and not os.path.islink(full):
            shutil.rmtree(full, ignore_errors=True)
        else:
            try:
                os.unlink(full)
            except OSError:
                pass


def slot_main(mode):
    """Helper modes, started as the slot's uid by as_slot()."""
    payload = json.loads(sys.stdin.read() or '{}')
    # Every process of this uid except this one: what the run left running (the slot is exclusive meanwhile).
    try:
        os.kill(-1, signal.SIGKILL)
    except OSError:
        pass
    if mode == 'kill':
        return
    base = payload['base']
    if mode == 'collect':
        reopen(base)
        outputs, truncated = gather(payload['out'], payload.get('before'), payload['cap'])
        sys.stdout.write(json.dumps({'outputs': outputs, 'truncated': truncated}))
        return
    if mode == 'cleanup':
        remove_contents(base)
        # Shared memory and other world-writable places: whatever this uid left there.
        for shared in ('/dev/shm', '/tmp'):
            try:
                for n in os.listdir(shared):
                    full = os.path.join(shared, n)
                    try:
                        if os.lstat(full).st_uid != os.getuid():
                            continue
                        if os.path.isdir(full) and not os.path.islink(full):
                            shutil.rmtree(full, ignore_errors=True)
                        else:
                            os.unlink(full)
                    except OSError:
                        pass
            except OSError:
                pass


def run(job, uid=None):
    files = job.get('files') or []
    script = safe_path(job.get('script', ''))
    if not script:
        return 400, {'error': 'Ungültiges Skript'}
    args = [str(a) for a in (job.get('args') or [])][:50]
    timeout = max(1, min(int(job.get('timeoutMs') or 60_000), 600_000)) / 1000
    base = tempfile.mkdtemp(prefix='run-', dir=RUN_ROOT if uid is not None else None)
    skill, out, home = (os.path.join(base, d) for d in ('skill', 'out', 'home'))
    handed = False
    try:
        for d in (skill, out, home, os.path.join(base, 'tmp')):
            os.makedirs(d)
        write_files(skill, files)
        workspace = job.get('workspace')
        before = write_files(out, workspace) if isinstance(workspace, list) else None
        inputs = job.get('inputs') or []
        if inputs:
            # The chat's files: read-only, reachable as ./dateien/ from the working folder (a link, never returned).
            folder = os.path.join(base, 'inputs')
            os.makedirs(folder)
            write_files(folder, inputs)
            for root, _dirs, names in os.walk(folder):
                for n in names:
                    os.chmod(os.path.join(root, n), 0o444)
                os.chmod(root, 0o555)
            link = os.path.join(out, INPUT_LINK)
            if not os.path.lexists(link):
                os.symlink(folder, link)
        target = os.path.join(skill, script)
        if not os.path.isfile(target):
            return 400, {'error': f'Skript „{script}“ gibt es im Skill nicht'}
        # The skill stays read-only for the script.
        for root, dirs, names in os.walk(skill):
            for n in names:
                os.chmod(os.path.join(root, n), 0o555 if root.startswith(os.path.join(skill, 'scripts')) else 0o444)
            os.chmod(root, 0o555)
        ext = os.path.splitext(script)[1].lower()
        command = INTERPRETERS.get(ext)
        if command and not shutil.which(command[0]):
            return 400, {'error': f'{command[0]} ist in der Sandbox nicht installiert'}
        argv = (command or []) + [target] + args
        env = {
            'PATH': '/usr/local/bin:/usr/bin:/bin',
            'HOME': home,
            'TMPDIR': os.path.join(base, 'tmp'),
            'LANG': 'C.UTF-8',
            'PYTHONDONTWRITEBYTECODE': '1',
            'PYTHONIOENCODING': 'utf-8',
            'SKILL_DIR': skill,
            'OUTPUT_DIR': out,
            # Numeric libraries start a thread per core otherwise (each counts against the process limit).
            'OPENBLAS_NUM_THREADS': '1',
            'OMP_NUM_THREADS': '1',
            'MKL_NUM_THREADS': '1',
            'MPLCONFIGDIR': os.path.join(base, 'tmp'),
        }
        if uid is not None:
            hand_over(base, uid)
            handed = True
        started = time.time()
        proc = subprocess.Popen(argv, cwd=out if uid is None else None, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                start_new_session=True, preexec_fn=limits if uid is None else dropper(uid, out))
        timed_out = False
        try:
            stdout, stderr = proc.communicate(input=str(job.get('stdin') or '').encode(), timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            kill_tree(proc, uid)
            stdout, stderr = proc.communicate()
        cap = MAX_OUTPUTS if before is None else MAX_WORKSPACE_FILES
        if uid is None:
            # Whatever the script left running in the background ends with it.
            kill_tree(proc, uid)
            outputs, truncated = gather(out, before, cap)
        else:
            # Read back with the slot's uid (it also ends what the script left running).
            done = as_slot(uid, 'collect', {'base': base, 'out': out, 'before': before, 'cap': cap})
            try:
                got = json.loads(done.stdout or b'{}')
            except ValueError:
                got = {}
            outputs, truncated = got.get('outputs') or [], bool(got.get('truncated'))
            if done.returncode != 0:
                sys.stderr.write('sandbox: collect failed: ' + done.stderr.decode('utf-8', 'replace')[-2000:] + '\n')
        cut = lambda b: b[:MAX_STREAM].decode('utf-8', 'replace') + ('\n[… gekürzt]' if len(b) > MAX_STREAM else '')
        return 200, {'exitCode': proc.returncode, 'timedOut': timed_out, 'ms': int((time.time() - started) * 1000), 'stdout': cut(stdout), 'stderr': cut(stderr), 'outputs': outputs, 'truncated': truncated}
    finally:
        if handed:
            try:
                as_slot(uid, 'cleanup', {'base': base})
            except subprocess.SubprocessError:
                pass
            try:
                os.rmdir(base)  # root owns /tmp/vsb; the slot emptied its folder
            except OSError as e:
                sys.stderr.write(f'sandbox: run folder left behind: {e}\n')
        else:
            for root, dirs, _names in os.walk(base):
                for d in dirs:
                    try:
                        os.chmod(os.path.join(root, d), 0o755)
                    except OSError:
                        pass
            shutil.rmtree(base, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # no client address on a Unix socket; quiet by default
        if os.environ.get('SANDBOX_LOG'):
            sys.stderr.write((fmt % args) + '\n')

    def address_string(self):
        return 'unix'

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != '/health':
            return self.reply(404, {'error': 'not found'})
        tools = [t for t in ('python3', 'bash', 'node', 'jq', 'ruby', 'perl') if shutil.which(t)]
        global PACKAGES
        if PACKAGES is None:
            PACKAGES = installed_packages()
        self.reply(200, {'ok': True, 'python': sys.version.split()[0], 'tools': tools, 'features': ['workspace', 'inputs'], 'packages': PACKAGES,
                         'isolation': 'uid' if PRIVILEGED else 'none'})

    def do_POST(self):
        if self.path != '/run':
            return self.reply(404, {'error': 'not found'})
        length = int(self.headers.get('Content-Length') or 0)
        if length <= 0 or length > MAX_REQUEST:
            return self.reply(413, {'error': 'Anfrage zu groß'})
        try:
            job = json.loads(self.rfile.read(length))
        except ValueError:
            return self.reply(400, {'error': 'Kein JSON'})
        if PRIVILEGED:
            try:
                uid = SLOTS.get_nowait()
            except queue.Empty:
                return self.reply(429, {'error': 'Die Sandbox ist ausgelastet'})
        elif not PARALLEL.acquire(blocking=False):
            return self.reply(429, {'error': 'Die Sandbox ist ausgelastet'})
        else:
            uid = None
        try:
            status, body = run(job, uid)
        except Exception as e:  # keep serving
            status, body = 500, {'error': f'Sandbox-Fehler: {e}'}
        finally:
            if uid is None:
                PARALLEL.release()
            else:
                SLOTS.put(uid)
        self.reply(status, body)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def prepare(sock):
    """Root only: the socket folder belongs to root (old volumes still belong to uid 10001), run folders live in a
    root-owned folder nobody can list, /tmp is not writable for the slots, and dropping to a slot uid works."""
    folder = os.path.dirname(sock) or '.'
    os.makedirs(folder, exist_ok=True)
    try:
        os.chown(folder, 0, 0)
        os.chmod(folder, 0o755)
        os.makedirs(RUN_ROOT, exist_ok=True)
        os.chown(RUN_ROOT, 0, 0)
        os.chmod(RUN_ROOT, 0o711)
        tmp = os.path.dirname(RUN_ROOT)
        if os.stat(tmp).st_uid == 0:
            os.chmod(tmp, 0o755)
    except OSError as e:
        sys.exit(f'sandbox: cannot prepare folders ({e}) – the container needs cap_add: [CHOWN, SETUID, SETGID]')
    if len(SLOT_UIDS) < PARALLEL_RUNS or any(u <= 0 for u in SLOT_UIDS):
        sys.exit('sandbox: SANDBOX_UIDS needs one uid (> 0) per parallel run')
    try:
        subprocess.run(['/bin/true'], check=True, preexec_fn=dropper(SLOT_UIDS[0]), timeout=10)
    except (subprocess.SubprocessError, OSError) as e:
        sys.exit(f'sandbox: cannot switch to uid {SLOT_UIDS[0]} ({e}) – the container needs cap_add: [CHOWN, SETUID, SETGID]')
    for uid in SLOT_UIDS[:PARALLEL_RUNS]:
        SLOTS.put(uid)


def main():
    if len(sys.argv) == 2 and sys.argv[1] in ('--kill', '--collect', '--cleanup'):
        return slot_main(sys.argv[1][2:])
    ap = argparse.ArgumentParser()
    ap.add_argument('--socket', default=os.environ.get('SANDBOX_SOCKET', '/sandbox/run.sock'))
    ap.add_argument('--parent-pid', type=int, default=0, help='stop when this process is gone (tests)')
    a = ap.parse_args()
    if PRIVILEGED:
        prepare(a.socket)
    try:
        os.unlink(a.socket)
    except FileNotFoundError:
        pass
    os.makedirs(os.path.dirname(a.socket) or '.', exist_ok=True)
    srv = Server(a.socket, Handler)
    # The server container runs as another user (PUID); the socket lives in a volume only the two share.
    os.chmod(a.socket, 0o666)
    signal.signal(signal.SIGTERM, lambda *_: (srv.server_close(), sys.exit(0)))
    print(f'sandbox listening on {a.socket} (isolation: {"uid per run" if PRIVILEGED else "none"})', flush=True)
    if a.parent_pid:
        def watch():
            while True:
                time.sleep(2)
                try:
                    os.kill(a.parent_pid, 0)
                except OSError:
                    os._exit(0)
        threading.Thread(target=watch, daemon=True).start()
    srv.serve_forever()


if __name__ == '__main__':
    main()
