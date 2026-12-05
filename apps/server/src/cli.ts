import fs from 'node:fs/promises';
import path from 'node:path';
import { createServices } from './app.js';
import { loadConfig } from './config.js';
import { importVault } from './services/vault-import.js';

const USAGE = `Vault Server – Kommandozeile

  node server.js                         Server starten
  node server.js import <ordner> --owner <benutzer> [--name <vaultname>]
                                         Bestehenden (Obsidian-)Vault-Ordner importieren
  node server.js reset-password <benutzer> <neues-passwort>
                                         Passwort zurücksetzen (z.B. ausgesperrter Admin)
  node server.js remove-protection <vault-id> <pfad>
                                         Kennwortschutz ohne Kennwort entfernen (Notfall)
`;

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function copyDir(src: string, dest: string): Promise<number> {
  let count = 0;
  await fs.mkdir(dest, { recursive: true });
  for (const e of await fs.readdir(src, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) count += await copyDir(s, d);
    else if (e.isFile()) {
      await fs.copyFile(s, d);
      count++;
    }
  }
  return count;
}

/** Returns true if a CLI command was handled (the server must not start). */
export async function runCli(args: string[]): Promise<boolean> {
  const cmd = args[0];
  if (!cmd) return false;
  if (cmd === '--help' || cmd === 'help') {
    console.log(USAGE);
    return true;
  }
  const config = loadConfig({ watchFiles: false, logLevel: 'silent' });
  const services = createServices(config);
  try {
    if (cmd === 'import') {
      const source = args[1];
      const ownerName = arg(args, '--owner');
      if (!source || !ownerName) throw new Error('Aufruf: import <ordner> --owner <benutzer> [--name <vaultname>]');
      const st = await fs.stat(source).catch(() => null);
      if (!st?.isDirectory()) throw new Error(`Ordner nicht gefunden: ${source}`);
      const owner = services.users.getByUsername(ownerName);
      if (!owner) throw new Error(`Benutzer nicht gefunden: ${ownerName}`);
      const name = arg(args, '--name') ?? path.basename(path.resolve(source));
      const { vault, files, notes } = await importVault(services, owner.id, (dir) => copyDir(path.resolve(source), dir).then(() => undefined), {
        name,
        description: `Importiert aus ${path.resolve(source)}`,
        fallbackName: name,
        unwrapSingleRoot: false,
      });
      services.users.audit(owner.id, 'vault.import', vault.id, { source: path.resolve(source), files });
      console.log(`Vault „${vault.name}“ (${vault.id}) importiert: ${files} Dateien, ${notes} Notizen indiziert.`);
      return true;
    }
    if (cmd === 'reset-password') {
      const [, username, password] = args;
      if (!username || !password) throw new Error('Aufruf: reset-password <benutzer> <neues-passwort>');
      const user = services.users.getByUsername(username);
      if (!user) throw new Error(`Benutzer nicht gefunden: ${username}`);
      if (password.length < 8) throw new Error('Passwort muss mindestens 8 Zeichen haben');
      await services.users.update(user.id, { password, disabled: false });
      console.log(`Passwort für ${username} gesetzt, Benutzer aktiviert.`);
      return true;
    }
    if (cmd === 'remove-protection') {
      const [, vaultId, target] = args;
      if (!vaultId || !target) throw new Error('Aufruf: remove-protection <vault-id> <pfad>');
      if (!services.vaults.exists(vaultId)) throw new Error(`Vault nicht gefunden: ${vaultId}`);
      if (!services.protections.forceRemove(vaultId, target)) throw new Error(`Kein Kennwortschutz für „${target}“`);
      services.users.audit(null, 'protection.force-remove', vaultId, { path: target });
      console.log(`Kennwortschutz für „${target}“ entfernt.`);
      return true;
    }
    console.error(`Unbekannter Befehl: ${cmd}\n\n${USAGE}`);
    process.exitCode = 1;
    return true;
  } catch (e) {
    console.error(`Fehler: ${(e as Error).message}`);
    process.exitCode = 1;
    return true;
  } finally {
    services.db.close();
  }
}
