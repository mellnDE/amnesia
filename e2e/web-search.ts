import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The web search lives in the tools popover since 2.15.0 (variant III): on means its globe sits on the tools chip.
 * Shared by the specs that switch it.
 */
export const webSearchIcon = (page: Page) => page.locator('.ai-tools-chip [data-tool="web"]');

export async function setWebSearch(page: Page, on: boolean) {
  // The chip shows up with the loaded config; only then the icons tell the state.
  await expect(page.locator('.ai-tools-chip')).toBeVisible();
  if (((await webSearchIcon(page).count()) > 0) === on) return;
  await page.locator('.ai-tools-chip').click();
  await page.locator('.ai-mcp-pop').getByRole('switch', { name: 'Websuche' }).click();
  await page.keyboard.press('Escape');
  await expect(webSearchIcon(page)).toHaveCount(on ? 1 : 0);
}

/** "Vor jeder Antwort suchen" (Vault-Wissen, in the tools menu since B-16): on means its icon sits on the tools chip. */
export const searchFirstIcon = (scope: Page | Locator) => scope.locator('.ai-tools-chip [data-tool="knowledge"]');

/** Sets it in the composer in `scope` (the page, or the vault panel), the menu closed again; `name` for other languages. */
export async function setSearchFirst(scope: Page | Locator, on: boolean, name = 'Vor jeder Antwort suchen') {
  const chip = scope.locator('.ai-tools-chip');
  await expect(chip).toBeVisible();
  if (((await searchFirstIcon(scope).count()) > 0) === on) return;
  await chip.click();
  const row = scope.locator('.ai-mcp-pop').getByRole('switch', { name });
  await row.click();
  await expect(row).toBeChecked({ checked: on });
  await chip.click();
  await expect(scope.locator('.ai-mcp-pop')).toHaveCount(0);
  await expect(searchFirstIcon(scope)).toHaveCount(on ? 1 : 0);
}
