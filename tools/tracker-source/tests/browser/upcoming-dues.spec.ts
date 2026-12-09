import { test, expect } from '@playwright/test';

test('Android Home tracks a bill without posting until a payment is confirmed', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-14T12:00:00Z'));
  await page.setViewportSize({ width: 360, height: 860 });
  await page.route('https://*.supabase.co/**', r => r.abort());
  await page.route('https://api.github.com/**', r => r.abort());
  await page.goto('/tests/browser/harness.html?android=1');
  const dues = page.locator('.android-home .upcoming-dues');
  await expect(dues.getByText('EMI', { exact: true })).toBeVisible();
  const recorded = () => page.evaluate(() => JSON.parse(localStorage.getItem('savings-expence-v1')!).data.entries.length);
  const originalCount = await recorded();

  await dues.getByRole('button', { name: 'Add recurring bill' }).click();
  let dialog = page.getByRole('dialog', { name: 'Add recurring bill' });
  await dialog.getByLabel('Expense category').selectOption('bill');
  await dialog.getByLabel('First due date').fill('2026-11-26');
  await dialog.getByLabel('Bill amount (₹)').fill('300');
  await dialog.getByRole('button', { name: 'Review reminder' }).click();
  await page.getByRole('dialog', { name: 'Save recurring bill?' }).getByRole('button', { name: 'Save bill reminder' }).click();
  await expect(dues.getByRole('button', { name: 'Review payment for Bill' })).toHaveCount(0);
  await expect.poll(recorded).toBe(originalCount);
  await dues.getByRole('button', { name: '30 days', exact: true }).click();
  await expect(dues.getByRole('button', { name: '30 days', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dues.getByText('Test phone EMI', { exact: true })).toBeVisible();

  await dues.getByRole('button', { name: 'Review payment for Bill' }).click();
  dialog = page.getByRole('dialog', { name: 'Review Bill payment' });
  await dialog.getByLabel('Payment account').selectOption('__unallocated');
  await dialog.getByLabel('Amount actually paid (₹)').fill('120');
  await dialog.getByRole('button', { name: 'Review before saving' }).click();
  const newExpense = page.getByRole('dialog', { name: 'Record a new bill payment?' });
  await newExpense.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(recorded).toBe(originalCount);
  await dialog.getByRole('button', { name: 'Review before saving' }).click();
  await newExpense.getByRole('button', { name: 'Record new expense' }).click();
  await expect(dues.getByText('Part recorded', { exact: true })).toBeVisible();
  await expect.poll(recorded).toBe(originalCount + 1);

  // Seed one ordinary recorded transaction through the local-only fixture store.
  await page.evaluate(async () => {
    const name = '../../src/store.ts';
    const { store } = await import(name);
    store.change('Add a synthetic existing receipt', (p: { entries: unknown[] }) => p.entries.push({
      id: 'receipt-android', date: '2026-11-14', categoryId: 'bill', description: 'Existing receipt',
      amount: 180, payment: 'UPI', notes: '',
    }));
    await store.flush();
  });
  await dues.getByRole('button', { name: 'Review payment for Bill' }).click();
  await dialog.getByLabel('I already recorded this payment').check();
  await dialog.getByLabel('Existing transaction').selectOption('entry:receipt-android');
  await dialog.getByRole('button', { name: 'Review before saving' }).click();
  await page.getByRole('dialog', { name: 'Link this payment?' }).getByRole('button', { name: 'Link existing payment' }).click();
  await expect(dues.getByText('Payment recorded', { exact: true })).toBeVisible();
  await expect.poll(recorded).toBe(originalCount + 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
});
