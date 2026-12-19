const { chromium } = require('playwright-core');
module.exports = async (host, token) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    chromiumSandbox: true,
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1512, height: 1000 } });
    await p.route('**/*', (r) => (r.request().url().startsWith(host) ? r.continue() : r.abort()));
    p.setDefaultTimeout(18000);
    p.on('pageerror', (e) => console.log(e.message));
    p.on('response', (r) => {
      if (r.status() >= 400) console.log(r.status(), r.url().split('?')[0]);
    });
    await p.addInitScript((t) => localStorage.setItem('brit_token', t), token);
    await p.goto(host + '/superadmin/learners');
    const shot = async (name) => {
      await p.waitForTimeout(400);
      await p.screenshot({ path: '../learner-review/' + name + '.png', fullPage: true });
    };
    await p.getByText('James Example', { exact: true }).waitFor();
    await shot('directory');
    await p.locator('tr', { hasText: 'James Example' }).getByText('Manage').click();
    await p.getByText('Batch permissions').waitFor();
    await p.getByLabel('Permission batch').selectOption({ label: 'September · Data Analytics' });
    await shot('permissions');
    p.on('dialog', (dialog) => dialog.accept());
    for (const expected of [false, true]) {
      await p.getByLabel('Permission batch').selectOption({ label: 'December · Data Analytics' });
      const toggle = p.getByRole('switch', { name: 'Study materials' });
      await toggle.click();
      const saved = p.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/access/'));
      await p.getByRole('button', { name: 'Save permissions' }).click();
      require('node:assert/strict').equal((await saved).status(), 200);
      await p.getByText('Changes saved.').waitFor();
      await p.getByLabel('Permission batch').selectOption({ label: 'December · Data Analytics' });
      require('node:assert/strict').equal(await toggle.isChecked(), expected);
    }
    await p.getByText('Class attendance', { exact: true }).click();
    await p.getByLabel('Filter batch').selectOption({ label: 'December · Data Analytics' });
    await p.getByLabel('Class', { exact: true }).selectOption({ index: 2 });
    await p.getByLabel('Select James Example').check();
    await shot('attendance');
    await p.setViewportSize({ width: 390, height: 850 });
    await shot('mobile');
  } finally {
    await browser.close();
  }
};
