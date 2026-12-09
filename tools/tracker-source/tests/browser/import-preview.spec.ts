import { expect, test } from '@playwright/test';

test('a failed replacement file cannot apply an older preview or modify saved data', async ({ page }) => {
  await page.route('https://*.supabase.co/**', (route) => route.abort());
  await page.route('https://api.github.com/**', (route) => route.abort());
  // Two ordinary CSV files. Simulate an inspection failure only for the second filename.
  await page.route('**/src/io/import.ts*', async (route) => {
    const response = await route.fetch();
    const original = await response.text();
    const signature = /export async function inspectColumns\(bytes, name\)\s*\{/;
    if (!signature.test(original)) throw Error('Missing test mock insertion point for inspectColumns');
    const body = original.replace(signature, '$& if (name === "second.csv") throw Error("Cannot inspect this workbook in this test.");');
    await route.fulfill({ response, body });
  });
  await page.goto('/tests/browser/harness.html?android=1');
  await page.getByRole('button', { name: 'More screens' }).click();
  await page.locator('.android-more-card').filter({ has: page.getByText('Import and Export', { exact: true }) }).click();
  await expect(page.getByRole('heading', { name: 'Bring your Excel plan with you' })).toBeVisible();
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('savings-expence-v1')!).data.entries);
  const originalEntries = await saved();
  await page.evaluate(() => {
    let selection = 0;
    window.desktop!.openFile = async () => {
      const first = selection++ === 0;
      return {
        name: first ? 'first.csv' : 'second.csv',
        bytes: new TextEncoder().encode('Date,Category,Description,Amount\n2026-12-03,Meals,' +
          (first ? 'First synthetic purchase,5' : 'Second synthetic purchase,7')),
      };
    };
  });
  const pick = page.getByRole('button', { name: 'Import Excel or CSV' });
  await pick.click();
  await expect(page.getByRole('heading', { name: 'first.csv' })).toBeVisible();
  await expect(page.getByText('First synthetic purchase')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply import' })).toBeEnabled();
  await pick.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Cannot inspect this workbook in this test.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply import' })).toHaveCount(0);
  await expect(page.getByText('First synthetic purchase')).toHaveCount(0);
  expect(await saved()).toEqual(originalEntries);
});
