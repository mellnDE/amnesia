/**
 * 2.36 E: packs a module folder into the ZIP that Administration › Module installs.
 *
 *   npm run module:pack -- modules/examples/dashboard            → dist/modules/<id>-<version>.zip
 *   npm run module:pack -- <folder> --out some/where.zip
 *
 * It checks what the server would refuse (manifest schema and rules, entry page, limits, links) and warns about what
 * would not work in the sandboxed frame (inline scripts and styles, outside addresses, files that are not served).
 * Only file types the server serves are packed; hidden files, `node_modules` and source maps stay out. The ZIP is
 * reproducible (sorted names, fixed dates). The server checks everything again – this is a help, not a boundary.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, type Zippable } from 'fflate';
import { isReservedName, MODULE_FILE_TYPES, MODULE_LIMITS, moduleManifestProblems, moduleManifestSchema, normalizeVaultPath, type ModuleManifest } from '@vault/shared';

export class PackError extends Error {}

export interface PackOptions {
  sign?: {
    privateKeyPem: string;
    keyId?: string;
  };
}

export interface PackResult {
  manifest: ModuleManifest;
  zip: Uint8Array;
  /** Packed paths (sorted, `module.json` among them). */
  files: string[];
  /** Left out: their type is not served (README, sources …). */
  skipped: string[];
  warnings: string[];
}

const SDK_SRC = '/api/v1/module-sdk/v1.js';
const FIXED_DATE = new Date(2000, 0, 1);

/** Walks the folder: relative paths with "/" (hidden entries, node_modules and links are handled here). */
function walk(root: string, rel = ''): { files: string[]; links: string[] } {
  const out = { files: [] as string[], links: [] as string[] };
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) out.links.push(p);
    else if (e.isDirectory()) {
      const sub = walk(root, p);
      out.files.push(...sub.files);
      out.links.push(...sub.links);
    } else if (e.isFile()) out.files.push(p);
  }
  return out;
}

/** Attributes of every tag (comments left out), quoted or not. */
function tagAttrs(markup: string): { tag: string; name: string; value: string }[] {
  const out: { tag: string; name: string; value: string }[] = [];
  for (const t of markup.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    for (const a of t[2].matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out.push({ tag: t[1].toLowerCase(), name: a[1].toLowerCase(), value: a[2] ?? a[3] ?? a[4] ?? '' });
  }
  return out;
}

const OUTSIDE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;

/** What the frame's policy (`MODULE_FRAME_CSP`) would block in an HTML or SVG file. */
export function htmlWarnings(file: string, html: string, entry: boolean): string[] {
  const w: string[] = [];
  const markup = html.replace(/<!--[\s\S]*?-->/g, '');
  const inlineScript = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of markup.matchAll(inlineScript)) {
    if (m[1].trim() && !/type\s*=\s*["']?application\/(ld\+)?json/i.test(m[0])) {
      w.push(`${file}: Inline-Skript wird von der Sicherheitsrichtlinie blockiert – in eine eigene .js-Datei auslagern`);
      break;
    }
  }
  const attrs = tagAttrs(markup);
  if (/<style\b/i.test(markup) || attrs.some((a) => a.name === 'style')) w.push(`${file}: Inline-Styles (<style> oder style="…") werden blockiert – in eine .css-Datei auslagern`);
  if (attrs.some((a) => /^on[a-z]+$/.test(a.name))) w.push(`${file}: Ereignis-Attribute (onclick="…") werden blockiert – addEventListener verwenden`);
  if (attrs.some((a) => ['src', 'href', 'xlink:href', 'srcset', 'poster', 'data'].includes(a.name) && (OUTSIDE.test(a.value.trim()) || /^javascript:/i.test(a.value.trim())))) w.push(`${file}: Adressen außerhalb des Moduls (http…, //…) werden blockiert – Dateien mitliefern`);
  if (entry && !attrs.some((a) => a.tag === 'script' && a.name === 'src' && a.value.trim() === SDK_SRC)) w.push(`${file}: Das SDK fehlt – <script src="${SDK_SRC}"></script> einbinden`);
  return w;
}

/** What the policy blocks in a stylesheet: outside addresses in url() and @import. */
export function cssWarnings(file: string, css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const refs = [...text.matchAll(/url\(\s*["']?([^"')]*)/gi), ...text.matchAll(/@import\s+["']([^"']*)/gi)].map((m) => m[1].trim());
  return refs.some((r) => OUTSIDE.test(r)) ? [`${file}: Adressen außerhalb des Moduls in url()/@import werden blockiert – Dateien mitliefern`] : [];
}

/** Local files an HTML page points at (src/href), as paths in the package; outside, absolute and data: addresses left out. */
export function localRefs(file: string, html: string): string[] {
  const dir = path.posix.dirname(file);
  const out: string[] = [];
  for (const a of tagAttrs(html)) {
    if (!['src', 'href'].includes(a.name) || (a.tag === 'a' && a.name === 'href')) continue;
    const v = a.value.trim().replace(/[?#].*$/, '');
    if (!v || v.startsWith('/') || OUTSIDE.test(v) || /^[a-z][a-z0-9+.-]*:/i.test(v)) continue;
    out.push(path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, v)));
  }
  return out;
}

/** A path inside the module as the server takes it (`safeRelative`): null when not allowed. */
function safeEntry(p: string): string | null {
  if (p.includes('\\') || p.includes('\0')) return null;
  const parts = p.split('/').filter((x) => x !== '');
  if (!parts.length || parts.some((x) => x === '.' || x === '..' || x.startsWith('.') || x === 'module.json' || x.endsWith('.map'))) return null;
  return parts.join('/');
}

/** Checks and packs one module folder. Throws PackError with every problem found. */
export function packModule(dir: string, opts?: PackOptions): PackResult {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new PackError(`Kein Ordner: ${dir}`);
  const manifestFile = path.join(root, 'module.json');
  if (!fs.existsSync(manifestFile)) throw new PackError('module.json fehlt im Ordner');
  const manifestText = fs.readFileSync(manifestFile);
  if (manifestText.length > MODULE_LIMITS.manifestBytes) throw new PackError('module.json ist zu groß (höchstens 64 KB)');
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText.toString('utf8'));
  } catch {
    throw new PackError('module.json ist kein gültiges JSON');
  }
  const parsed = moduleManifestSchema.safeParse(raw);
  if (!parsed.success) throw new PackError(`module.json passt nicht zum Schema:\n${parsed.error.issues.map((i) => `  - ${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`).join('\n')}`);
  const manifest = parsed.data;

  const problems = [...moduleManifestProblems(manifest)];
  const { files: all, links } = walk(root);
  for (const l of links) problems.push(`Verknüpfungen (Symlinks) gehen nicht: ${l}`);
  const files: string[] = [];
  const skipped: string[] = [];
  for (const f of all.sort()) {
    if (f === 'module.json') continue;
    // Never served: source maps, other module.json files, stale module.sig, types the server does not know.
    if (f.endsWith('.map') || path.posix.basename(f) === 'module.json' || f === 'module.sig' || !Object.hasOwn(MODULE_FILE_TYPES, path.extname(f).toLowerCase())) skipped.push(f);
    else files.push(f);
  }
  // Names the server's unpacking refuses (the whole installation would fail): forbidden characters, a space or dot at
  // the end, names Windows reserves, two spellings that differ only in case (archive.ts).
  const spelled = new Map<string, string>();
  for (const f of files) {
    const nfc = f.normalize('NFC');
    if (normalizeVaultPath(nfc) !== nfc) problems.push(`Ungültiger Dateiname: ${f}`);
    else if (nfc.split('/').some(isReservedName)) problems.push(`Von Windows reservierter Name: ${f}`);
    const parts = nfc.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join('/');
      const known = spelled.get(sub.toLowerCase());
      if (known === undefined) spelled.set(sub.toLowerCase(), sub);
      else if (known !== sub) {
        problems.push(`Namen unterscheiden sich nur in Groß-/Kleinschreibung: ${known} und ${sub}`);
        break;
      }
    }
  }
  const entry = manifest.frontend === undefined ? undefined : safeEntry(manifest.frontend);
  if (entry === null || (entry && !/\.html?$/i.test(entry))) problems.push('„frontend“ muss eine HTML-Datei im Modul sein');
  else if (entry && !files.includes(entry)) problems.push(`Die Einstiegsdatei „${entry}“ fehlt`);

  const backendEntry = manifest.backend === undefined ? undefined : safeEntry(manifest.backend);
  if (backendEntry === null || (backendEntry && !/\.m?js$/i.test(backendEntry))) problems.push('„backend“ muss eine .js- oder .mjs-Datei im Modul sein');
  else if (backendEntry && !files.includes(backendEntry)) problems.push(`Die Backend-Datei „${backendEntry}“ fehlt`);

  const widgetEntries = new Set<string>();
  for (const w of manifest.widgets ?? []) {
    const we = safeEntry(w.entry);
    if (!we || !/\.html?$/i.test(we)) problems.push(`Widget „${w.id}“: entry muss eine HTML-Datei im Modul sein`);
    else if (!files.includes(we)) problems.push(`Die Widget-Datei „${we}“ fehlt`);
    else widgetEntries.add(we);
  }

  const totalCount = files.length + 1 + (opts?.sign ? 1 : 0);
  if (totalCount > MODULE_LIMITS.files) problems.push(`Zu viele Dateien (${totalCount}, höchstens ${MODULE_LIMITS.files})`);

  const warnings: string[] = [];
  const tree: Zippable = { 'module.json': [new Uint8Array(manifestText), { mtime: FIXED_DATE }] };
  const hashes: Record<string, string> = { 'module.json': createHash('sha256').update(manifestText).digest('hex') };
  let bytes = manifestText.length;
  for (const f of files) {
    const data = fs.readFileSync(path.join(root, f));
    bytes += data.length;
    hashes[f] = createHash('sha256').update(data).digest('hex');
    if (/\.html?$/i.test(f)) {
      let html: string;
      try {
        html = new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch {
        problems.push(`${f}: HTML muss UTF-8 sein`);
        continue;
      }
      if (data.length > MODULE_LIMITS.htmlBytes) problems.push(`${f}: HTML-Seite zu groß (höchstens 2 MB)`);
      warnings.push(...htmlWarnings(f, html, f === entry || widgetEntries.has(f)));
      for (const r of localRefs(f, html)) if (!files.includes(r)) warnings.push(`${f}: verweist auf „${r}“, das nicht im Paket ist`);
    } else if (/\.svg$/i.test(f)) {
      // Served with the same policy as the pages.
      warnings.push(...htmlWarnings(f, data.toString('utf8'), false));
    } else if (/\.css$/i.test(f)) {
      warnings.push(...cssWarnings(f, data.toString('utf8')));
    }
    tree[f] = [new Uint8Array(data), { mtime: FIXED_DATE }];
  }

  const packedFiles = ['module.json', ...files];
  if (opts?.sign) {
    let privKey;
    try {
      privKey = createPrivateKey(opts.sign.privateKeyPem);
    } catch {
      throw new PackError('Ungültiger privater Signaturschlüssel (PEM erwartet)');
    }
    if (privKey.asymmetricKeyType !== 'ed25519') throw new PackError('Nur ed25519-Schlüssel werden zum Signieren unterstützt');
    const pubDer = createPublicKey(privKey).export({ type: 'spki', format: 'der' });
    const keyId = opts.sign.keyId?.trim() || createHash('sha256').update(pubDer).digest('hex').slice(0, 16);
    const sortedHashes: Record<string, string> = {};
    for (const k of Object.keys(hashes).sort()) sortedHashes[k] = hashes[k];
    const payload = Buffer.from(JSON.stringify({ version: 1, algorithm: 'ed25519', keyId, files: sortedHashes }), 'utf8');
    const signature = sign(null, payload, privKey).toString('base64');
    const sigBuf = Buffer.from(JSON.stringify({ version: 1, algorithm: 'ed25519', keyId, files: sortedHashes, signature }, null, 2), 'utf8');
    bytes += sigBuf.length;
    tree['module.sig'] = [new Uint8Array(sigBuf), { mtime: FIXED_DATE }];
    packedFiles.push('module.sig');
  }

  if (bytes > MODULE_LIMITS.extractedBytes) problems.push(`Entpackt zu groß (${bytes} Bytes, höchstens 50 MB)`);
  if (problems.length) throw new PackError(problems.map((p) => `- ${p}`).join('\n'));

  const zip = zipSync(tree, { level: 9 });
  if (zip.length > MODULE_LIMITS.uploadBytes) throw new PackError(`Das ZIP ist zu groß (${zip.length} Bytes, höchstens 20 MB)`);
  return { manifest, zip, files: packedFiles, skipped, warnings };
}

function takeFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  return args.splice(idx, 2)[1] ?? '';
}

function main(argv: string[]) {
  const args = argv.flatMap((a) => {
    for (const f of ['--out=', '--sign=', '--key-id=']) {
      if (a.startsWith(f)) return [f.slice(0, -1), a.slice(f.length)];
    }
    return [a];
  });
  const out = takeFlag(args, '--out');
  const signPath = takeFlag(args, '--sign');
  const keyId = takeFlag(args, '--key-id');
  const dir = args[0];
  if (!dir || args.length > 1 || out === '' || signPath === '' || keyId === '' || (!signPath && keyId) || dir.startsWith('-')) {
    console.error('Aufruf: npm run module:pack -- <modulordner> [--out <datei.zip|ordner>] [--sign <priv.pem> [--key-id <id>]]');
    return 2;
  }
  try {
    const signOpts = signPath ? { privateKeyPem: fs.readFileSync(path.resolve(signPath), 'utf8'), ...(keyId ? { keyId } : {}) } : undefined;
    const r = packModule(dir, signOpts ? { sign: signOpts } : undefined);
    const name = `${r.manifest.id}-${r.manifest.version}.zip`;
    let file = out ? path.resolve(out) : path.resolve('dist/modules', name);
    if (out && (/[\\/]$/.test(out) || (fs.existsSync(file) && fs.statSync(file).isDirectory()))) file = path.join(file, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.zip);
    console.log(`${r.manifest.name} ${r.manifest.version} (${r.manifest.id}): ${r.files.length} Dateien, ${r.zip.length} Bytes`);
    console.log(`→ ${path.relative(process.cwd(), file) || file}`);
    const rights = (r.manifest.permissions ?? []).join(', ');
    console.log(`Rechte: ${rights || '(nur eigener Speicher)'}`);
    if (r.skipped.length) console.log(`Nicht gepackt (wird nicht ausgeliefert): ${r.skipped.join(', ')}`);
    for (const w of r.warnings) console.warn(`Warnung: ${w}`);
    return 0;
  } catch (e) {
    console.error(e instanceof PackError ? `Nicht gepackt:\n${e.message}` : e);
    return 1;
  }
}

/** Started as a script (also through a linked bin): compared after resolving links. */
function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
