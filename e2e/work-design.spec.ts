import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
test('Work design shows comparable weeks, actions and proof without writing to the API', async ({
  page,
}, info) => {
  const calls: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/work-design')) calls.push(req.url());
  });
  await page.goto('/work-design-example?lang=et');
  await expect(page.getByText('680 min', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('img').first()).toBeVisible();
  const overflow = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(1);
  await overflow();
  for (const role of ['Personalijuht', 'Tiimijuht', 'Juhtkond']) {
    await page.getByRole('button', { name: role, exact: true }).click();
    if (process.env.SAVE_EXAMPLES)
      await page.screenshot({
        path: 'docs/v5/' + info.project.name + '-' + role + '.jpg',
        quality: 85,
        scale: 'css',
        fullPage: true,
      });
  }
  await page.getByRole('button', { name: 'Tiimijuht', exact: true }).click();
  await page.getByRole('button', { name: '26 nädalat' }).click();
  await page.getByText('Lisa oma hinnang').first().click();
  await page.locator('select[name=novelty]').first().selectOption('new');
  await page.locator('select[name=interpretation]').first().selectOption('concern');
  await page.locator('select[name=decision]').first().selectOption('discuss');
  await page.getByRole('button', { name: /Proovi hindamist/ }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Andmeid ei salvestatud' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Findings' }).click();
  await expect(page.getByText('Outlook · sent', { exact: true })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await overflow();
  await page.getByRole('link', { name: 'Method' }).click();
  await expect(page.getByRole('heading', { name: 'How we review work patterns' })).toBeVisible();
  expect(calls).toEqual([]);
});
test('Generated emails fit narrow and desktop screens without remote assets', async ({
  page,
}, info) => {
  for (const kind of ['hr', 'manager', 'leadership'])
    for (const lang of ['en', 'et']) {
      await page.setContent(readFileSync('docs/v5/' + kind + '-' + lang + '.html', 'utf8'));
      expect(await page.locator('img').count()).toBe(0);
      await expect(page.getByRole('link')).toHaveAttribute(
        'href',
        'https://www.signaltrue.ai/work-design-example'
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
      ).toBeLessThanOrEqual(1);
      if (process.env.SAVE_EXAMPLES && kind === 'hr' && lang === 'et')
        await page.screenshot({
          path: '/tmp/' + info.project.name + '-hr.png',
          scale: 'css',
          fullPage: true,
        });
    }
});
