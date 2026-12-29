import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { aligned, bytes, day, gzip, scenario, xml } from '../support/generate.ts';
import { expectAccessible, expectFits, expect as strict, test } from './site.ts';

const expect = strict.configure({ timeout: 30_000 });

test.describe.configure({ timeout: 180_000 });

let folder = '';

const strangers: string[] = [];

test.beforeEach(({ page, origin }) => {
  folder = mkdtempSync(join(tmpdir(), 'umpty-dmarcread-'));
  strangers.length = 0;
  page.removeAllListeners('request');
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(`${origin}/`) && !url.startsWith(`blob:${origin}/`)) {
      strangers.push(url);
    }
  });
});

test.afterEach(() => {
  rmSync(folder, { recursive: true });
  expect(strangers).toEqual([]);
});

function put(name: string, data: Uint8Array): void {
  const path = join(folder, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

async function month(options: Parameters<typeof scenario>[0] = {}): Promise<void> {
  const days = options.days ?? 30;
  const from = Math.floor(Date.now() / 1000 / day) * day - (days + 1) * day;
  for (const file of (await scenario({ from, ...options })).files) {
    put(`reports/${file.name}`, file.data);
  }
}

test('a folder of reports gives an answer built from the senders, and each sender is decided by the user', async ({
  page,
}) => {
  await month({ provider: true });
  await page.goto('');
  await page.locator('#folder').setInputFiles(join(folder, 'reports'));
  await expect(
    page.getByText('900 of 6,255 messages in these reports would be refused', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('2 senders with refused mail need your decision')).toBeVisible();
  await expect(
    page.getByText(/^The reports run from .* 90 reports from 3 receivers/).first(),
  ).toBeVisible();
  const sender = page.getByRole('listitem').filter({ hasText: 'Is provider.test yours?' });
  await expect(sender).toContainText('If it is your service, let it sign with example.com.');
  const notMine = () => page.getByRole('radio', { name: 'Not mine: provider.test' });
  await notMine().focus();
  await page.keyboard.press('Space');
  await expect(notMine()).toBeChecked();
  await expect(notMine()).toBeFocused();
  await expect(
    page.getByText(/900 of 6,255 messages .* 630 of them from senders you decided about/),
  ).toBeVisible();
  await expect(page.getByText(/^Ready/)).toHaveCount(0);
  await page.getByRole('radio', { name: 'Not mine: 203.0.113.0/24, unknown' }).check();
  for (const box of await page.locator('[data-part="rare"] input').all()) {
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
    await expect(box).toBeFocused();
  }
  const period = page.getByRole('button', { name: 'Last 30 days' });
  await period.focus();
  await page.keyboard.press('Enter');
  await expect(period).toBeFocused();
  await expect(
    page.getByText('Ready for p=reject, if the 2 senders you ticked are not yours'),
  ).toBeVisible();
  await page.getByRole('radio', { name: 'Still to do: provider.test' }).check();
  await expect(page.getByText('1 sender of yours would be refused: repair it first')).toBeVisible();
});

test('the page says in one line that it is a trial version', async ({ page }) => {
  await page.goto('');
  await expect(page.getByText('Trial version: do not rely on the answers yet')).toBeVisible();
});

test('single files are read, and a file that cannot be read is named', async ({ page }) => {
  put('good.xml', bytes(xml({ rows: [aligned] })));
  put('cut.xml.gz', (await gzip(bytes(xml({ rows: [aligned] })))).slice(0, 80));
  put('notes.txt', bytes('x'));
  await page.goto('');
  await page
    .locator('#files')
    .setInputFiles([
      join(folder, 'good.xml'),
      join(folder, 'cut.xml.gz'),
      join(folder, 'notes.txt'),
    ]);
  await expect(page.getByText('1 read, 0 double, 1 left out, 1 not read')).toBeVisible();
  await expect(
    page.getByRole('row', { name: /cut\.xml\.gz.*not read.*damaged or cut off/ }),
  ).toBeVisible();
  await expect(page.getByRole('row', { name: /notes\.txt.*left out/ })).toBeVisible();
  await expect(page.getByText(/in these reports would be refused/)).toBeVisible();
});

test('text from a stranger is shown as text and made visible', async ({ page }) => {
  const evil = '<img src=x onerror="document.title=1"><script>document.title=2</script>';
  put(
    'a.xml',
    bytes(
      xml({
        org: `\u202Egnp${evil}`,
        id: 'a\nb',
        domain: 'example.com',
        rows: [{ ...aligned, ip: '192.0.2.10' }],
      }),
    ),
  );
  put(
    'b.xml',
    bytes(
      xml({
        id: 'b',
        rows: [{ ...aligned, dkimAuth: [{ domain: `${evil}.test`, result: 'pass' }], count: 3 }],
      }),
    ),
  );
  await page.goto('');
  await page.locator('#files').setInputFiles([join(folder, 'a.xml'), join(folder, 'b.xml')]);
  await expect(page.getByText(/in these reports would be refused/)).toBeVisible();
  await page.locator('summary', { hasText: /^Evidence$/ }).click();
  await expect(page.getByRole('cell', { name: /gnp/ }).first()).toContainText('<U+202E>gnp<img');
  expect(await page.locator('img[src="x"], script:not([src])').count()).toBe(0);
  expect(await page.title()).toBe('dmarcread');
});

test('a table is saved as CSV, and nothing in it runs as a formula', async ({ page }) => {
  put(
    'a.xml',
    bytes(
      xml({
        org: '=HYPERLINK("x")\u202E',
        id: 'a',
        rows: [{ ...aligned, dkimAuth: [{ domain: '=cmd', result: 'pass' }] }],
      }),
    ),
  );
  await page.goto('');
  await page.locator('#files').setInputFiles(join(folder, 'a.xml'));
  await page.locator('summary', { hasText: /^Evidence$/ }).click();
  const region = page.getByRole('region', { name: 'Records' });
  const download = page.waitForEvent('download');
  await region.locator('xpath=ancestor::div[1]').getByRole('button', { name: 'Save CSV' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('records.csv');
  const text = readFileSync(await saved.path(), 'utf8');
  expect(text.split('\r\n')[0]).toContain('Day,Receiver,Address,Messages');
  expect(text).toContain("'=HYPERLINK(");
  expect(text).not.toMatch(/(^|,)=/m);
  expect(text).toContain('<U+202E>');
  expect(text).not.toContain('\u202E');
});

test('the page cannot send anything anywhere', async ({ page }) => {
  await page.goto('');
  page.removeAllListeners('console');
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("connect-src 'none'");
  const outcome = await page.evaluate(async () => {
    const tries: Promise<string>[] = [
      fetch(location.href).then(
        () => 'sent',
        () => 'refused',
      ),
      new Promise((resolve) => {
        const request = new XMLHttpRequest();
        request.open('GET', location.href);
        request.onload = () => resolve('sent');
        request.onerror = () => resolve('refused');
        request.send();
      }),
      new Promise((resolve) => {
        try {
          const socket = new WebSocket(`ws://${location.host}/`);
          socket.onopen = () => resolve('sent');
          socket.onerror = () => resolve('refused');
        } catch {
          resolve('refused');
        }
      }),
      new Promise((resolve) => {
        try {
          navigator.sendBeacon(location.href, 'x') ? resolve('queued') : resolve('refused');
        } catch {
          resolve('refused');
        }
      }),
    ];
    return Promise.all(tries);
  });
  expect(outcome.slice(0, 3)).toEqual(['refused', 'refused', 'refused']);
});

test('files can be dropped', async ({ page }) => {
  put('a.xml', bytes(xml({ rows: [aligned] })));
  await page.goto('');
  const data = readFileSync(join(folder, 'a.xml')).toString('base64');
  await page.evaluate(async (base64) => {
    const content = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'dropped.xml', { type: 'text/xml' }));
    document
      .querySelector('#drop')
      ?.dispatchEvent(
        new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
      );
  }, data);
  await expect(page.getByText(/Files: 1 read, 0 double/)).toBeVisible();
  await page.locator('summary', { hasText: /^Files:/ }).click();
  await expect(page.getByRole('row', { name: /dropped\.xml.*read/ })).toBeVisible();
});

test('a large folder is read and the page stays usable', async ({ page }) => {
  await month({
    days: 30,
    receivers: [
      'receiver-a.test',
      'receiver-b.test',
      'receiver-c.test',
      'receiver-d.test',
      'receiver-e.test',
    ],
  });
  await page.goto('');
  await page.locator('#folder').setInputFiles(join(folder, 'reports'));
  await expect(page.getByText(/in these reports would be refused/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(/150 reports from 5 receivers/).first()).toBeVisible();
});

test('the result is accessible and fits a narrow screen', async ({ page }) => {
  await month({ provider: true, days: 14 });
  await page.goto('');
  await page.locator('#folder').setInputFiles(join(folder, 'reports'));
  await expect(page.getByText(/in these reports would be refused/)).toBeVisible();
  await page.locator('summary', { hasText: /^Evidence$/ }).click();
  await expectAccessible(page);
  await expectFits(page);
});

test('the keyboard reaches the choices', async ({ page, browserName }) => {
  test.skip(
    browserName === 'webkit',
    'Safari leaves buttons out of the Tab order unless the system setting for it is on',
  );
  await page.goto('');
  await page.getByRole('button', { name: 'Choose folder' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Choose files' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Choose files' })).toBeFocused();
});

for (const width of [1024, 1440]) {
  test(`the explanation of a sender has the whole width at ${width} px, and the choice is under it`, async ({
    page,
  }) => {
    await month({ provider: true });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('');
    await page.locator('#folder').setInputFiles(join(folder, 'reports'));
    const row = page.getByRole('listitem').filter({ hasText: 'Is provider.test yours?' });
    await expect(row).toBeVisible();
    const box = async (selector: string) => {
      const found = await row.locator(selector).boundingBox();
      if (found === null) {
        throw new Error(`no ${selector}`);
      }
      return found;
    };
    const whole = await row.boundingBox();
    const text = await box('[data-part="text"]');
    const choice = await box('[data-part="choice"]');
    expect(text.width).toBeGreaterThan((whole?.width ?? 0) * 0.8);
    expect(choice.y).toBeGreaterThan(text.y + text.height);
  });
}
