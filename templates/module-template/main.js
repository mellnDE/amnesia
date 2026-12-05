// @ts-check
/// <reference path="./vault.d.ts" />
// Start here: wait for the app, then call the host. Every call needs its right in module.json ("permissions").

const out = /** @type {HTMLElement} */ (document.getElementById('out'));

async function start() {
  const info = await vault.ready();
  try {
    const vaults = await vault.vaults.list();
    // Text only, never innerHTML: names come from users.
    out.textContent = `${info.module.id} – Vaults: ${vaults.map((v) => v.name).join(', ') || '–'}`;
  } catch (e) {
    out.textContent = /** @type {VaultError} */ (e).code === 'module_permission' ? 'Recht „vaults:read“ fehlt.' : 'Fehler beim Laden.';
  }
}

start();
