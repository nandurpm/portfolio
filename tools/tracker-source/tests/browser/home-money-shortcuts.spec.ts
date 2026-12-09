import { test, expect } from '@playwright/test';

for (const [platform, width] of [['android', 360], ['web', 1100]] as const) {
  test(`${platform} Home shortcuts use the selected month and retain the entry workflow`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-14T12:00:00Z'));
    await page.setViewportSize({ width, height: 850 });
    await page.route('https://*.supabase.co/**', route => route.abort());
    await page.route('https://api.github.com/**', route => route.abort());
    await page.goto('/tests/browser/harness.html' + (platform === 'android' ? '?android=1' : ''));
    const monthPicker = page.getByLabel('Review month', { exact: true }).first();
    await monthPicker.selectOption('2026-11');

    const budgets = page.getByRole('region', { name: 'Category budgets', exact: true });
    const row = budgets.getByRole('button', { name: /^View .* entries for November 2026$/ }).first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByLabel('Filter month', { exact: true })).toHaveValue('2026-11');
    await expect(page.getByLabel('Filter category', { exact: true })).not.toHaveValue('');
    await expect(page.getByText('Matching daily entries through', { exact: false })).toBeVisible();
  });
}

test('Android Home opens a blank expense draft and selected monthly report', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-14T12:00:00Z'));
  await page.setViewportSize({ width: 393, height: 850 });
  await page.route('https://*.supabase.co/**', route => route.abort());
  await page.route('https://api.github.com/**', route => route.abort());
  await page.goto('/tests/browser/harness.html?android=1');
  const home = page.locator('.android-home');
  await home.getByLabel('Review month', { exact: true }).selectOption('2026-11');
  await home.getByRole('button', { name: 'View report', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Monthly PDF' })).toBeFocused();
  await expect(page.getByText('November 2026: category totals', { exact: false })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Phone navigation' });
  await nav.getByRole('button', { name: 'Home', exact: true }).click();
  await home.getByRole('button', { name: 'Add expense', exact: true }).click();
  const amount = page.getByLabel('New transaction amount', { exact: true });
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue('');
});
