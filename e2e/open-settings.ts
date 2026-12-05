import type { Page } from '@playwright/test';

/**
 * Opens the settings (2.34): the gear left the top bar, the settings sit in the account menu. Where a screen has its
 * own "Einstellungen" button (vault without the bar, Ask AI) that one is used; with neither, the shortcut.
 */
export async function openAppSettings(p: Page) {
  const own = p.getByRole('button', { name: 'Einstellungen', exact: true }).first();
  const account = p.getByTestId('util-account');
  await own.or(account).first().waitFor({ timeout: 5000 }).catch(() => undefined);
  if (await own.isVisible().catch(() => false)) return own.click();
  if (await account.isVisible().catch(() => false)) {
    await account.click();
    return p.locator('.context-menu').getByRole('menuitem', { name: /^Einstellungen/ }).click();
  }
  await p.keyboard.press('ControlOrMeta+,');
}
