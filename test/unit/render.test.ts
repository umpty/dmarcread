import { expect, test, vi } from 'vitest';
import { analyzeViews } from '../../src/analyze.ts';
import type { Choices } from '../../src/answer.ts';
import { ingest } from '../../src/ingest.ts';
import { type State, show } from '../../src/render.ts';
import { aligned, bytes, scenario, source, xml } from '../support/generate.ts';

async function render(
  files: Parameters<typeof source>[],
): Promise<{ root: HTMLElement; choices: Map<string, Choices>; state: State }> {
  const root = document.createElement('div');
  document.body.append(root);
  const views = analyzeViews(await ingest(files.map((args) => source(...args))));
  const state: State = { days: views[0]?.days ?? 0, choices: new Map() };
  show(root, views, state, Math.floor(Date.now() / 1000));
  return { root, choices: state.choices, state };
}

test('nothing found says so', async () => {
  const { root } = await render([['notes.txt', bytes('hello')]]);
  expect(root.textContent).toContain('No report was found');
  expect(root.textContent).toContain('0 read, 0 double, 1 left out, 0 not read');
});

test('strings of a stranger become text, with the characters that deceive written out', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const { root } = await render([
    [
      'a.xml',
      bytes(
        xml({
          org: `${evil}\u202E`,
          id: 'a',
          domain: `ex${'\u200B'}ample.com`,
          rows: [{ ...aligned, dkimAuth: [{ domain: evil, result: 'pass' }] }],
        }),
      ),
    ],
  ]);
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelector('h2')?.textContent).toBe('ex<U+200B>ample.com');
  expect(root.textContent).toContain('<U+202E>');
  expect(root.textContent).toContain(evil);
});

test('a table shows the first rows and the rest on request, and a long value is cut with the whole in the title', async () => {
  const rows = Array.from({ length: 250 }, (_, number) => ({
    ...aligned,
    ip: `192.0.2.${number % 250}`,
    count: 1,
    headerFrom: `h${'x'.repeat(100)}${number}.example.com`,
  }));
  const { root } = await render([['a.xml', bytes(xml({ rows }))]]);
  const records = [...root.querySelectorAll('details')].find(
    (element) => element.querySelector('summary')?.textContent === 'Records',
  );
  expect(records?.querySelectorAll('tbody tr')).toHaveLength(200);
  expect(records?.querySelector('td[title]')?.textContent?.endsWith('...')).toBe(true);
  const more = [...(records?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === 'Show all 250',
  );
  more?.click();
  expect(records?.querySelectorAll('tbody tr')).toHaveLength(250);
  expect(records?.querySelector('caption')?.textContent).toBe('');
});

test('the percentage of aligned mail is never rounded up to all or down to none', async () => {
  const { root } = await render([
    [
      'a.xml',
      bytes(
        xml({
          rows: [
            { ...aligned, count: 100_000 },
            {
              ip: '192.0.2.77',
              count: 1,
              dkim: 'fail',
              spf: 'fail',
              dkimAuth: [{ domain: 'example.com', result: 'pass' }],
            },
            {
              ...aligned,
              ip: '192.0.2.88',
              count: 1,
              dkim: 'fail',
              spf: 'fail',
              dkimAuth: [{ domain: 'late.example.com', result: 'pass' }],
            },
            {
              ip: '192.0.2.99',
              count: 99_999,
              dkim: 'pass',
              spf: 'pass',
              dkimAuth: [{ domain: 'late.example.com', result: 'pass' }],
            },
          ],
        }),
      ),
    ],
  ]);
  const cells = (name: string) =>
    [...(root.querySelector('tbody')?.querySelectorAll('tr') ?? [])].find((row) =>
      row.textContent?.startsWith(name),
    )?.textContent ?? '';
  expect(cells('example.com')).toContain('99.9 %');
  expect(cells('late.example.com')).toContain('99.9 %');
});

test('a sender is marked as not yours with the radio button, and the answer follows', async () => {
  const { files } = await scenario({
    provider: true,
    from: Math.floor(Date.now() / 1000 / 86400) * 86400 - 31 * 86400,
  });
  const { root, choices } = await render(
    files.map(({ name, data }): Parameters<typeof source> => [name, data]),
  );
  const state = () => root.querySelector('[data-part="verdict"]')?.getAttribute('data-state');
  expect(state()).toBe('decide');
  expect(root.querySelector('[data-part="line"]')?.textContent).toBe(
    '900 of 6,255 messages in these reports would be refused',
  );
  const radio = () =>
    root.querySelector<HTMLInputElement>('input[aria-label="Not mine: provider.test"]');
  radio()?.focus();
  radio()?.click();
  expect(choices.get('example.com')?.decided.get('provider.test')).toBe('notMine');
  expect(root.querySelector('[data-part="line"]')?.textContent).toBe(
    '900 of 6,255 messages in these reports would be refused, 630 of them from senders you ticked as not yours',
  );
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Not mine: provider.test');
  root.querySelector<HTMLInputElement>('input[aria-label="Mine: provider.test"]')?.click();
  expect(state()).toBe('decide');
});

test('the questions about rarely sent mail and the senders are all on the page, whole', async () => {
  const { files } = await scenario({
    provider: true,
    from: Math.floor(Date.now() / 1000 / 86400) * 86400 - 31 * 86400,
  });
  const { root } = await render(
    files.map(({ name, data }): Parameters<typeof source> => [name, data]),
  );
  expect(root.querySelectorAll('[data-part="rare"] input[type="checkbox"]')).toHaveLength(4);
  const text = root.querySelector('[data-part="senders"]')?.textContent ?? '';
  expect(text).toContain(
    'If it is your service, let it sign with example.com. If it is a mailing list or forwarder, p=reject refuses it. If it is somebody else, refusing is what you want.',
  );
  expect(text).not.toContain('...');
});

test('a file that could not be read stops the answer on the page, with its name', async () => {
  const { files } = await scenario({
    from: Math.floor(Date.now() / 1000 / 86400) * 86400 - 31 * 86400,
  });
  const { root } = await render([
    ...files.map(({ name, data }): Parameters<typeof source> => [name, data]),
    ['holiday.zip', new Uint8Array([0x50, 0x4b, 3, 4, 9])],
  ]);
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('evidence');
  expect(root.querySelector('[data-part="verdict"]')?.textContent).toContain('holiday.zip');
});

test('a period can be chosen', async () => {
  const { files } = await scenario({
    days: 40,
    from: Math.floor(Date.now() / 1000 / 86400) * 86400 - 41 * 86400,
  });
  const { root } = await render(
    files.map(({ name, data }): Parameters<typeof source> => [name, data]),
  );
  const buttons = [...root.querySelectorAll('[data-part="period"] button')];
  expect(buttons.map((button) => button.textContent)).toEqual([
    'Last 14 days',
    'Last 30 days',
    'All reports',
  ]);
  expect(root.textContent).toContain('90 reports');
  buttons
    .find((button) => button.textContent === 'Last 14 days')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(root.textContent).toMatch(/42 reports/);
});

test('a table is saved as CSV through a download, and the address is released afterwards', async () => {
  const { root } = await render([['a.xml', bytes(xml({ org: '=SUM(1)\u202E', rows: [aligned] }))]]);
  const blobs: Blob[] = [];
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob instanceof Blob ? blob : new Blob());
    return 'blob:test';
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const records = [...root.querySelectorAll('details')].find(
    (element) => element.querySelector('summary')?.textContent === 'Records',
  );
  [...(records?.querySelectorAll('button') ?? [])]
    .find((button) => button.textContent === 'Save CSV')
    ?.click();
  expect(click).toHaveBeenCalledOnce();
  const text = await blobs[0]?.text();
  expect(text?.split('\r\n')[0]).toContain('Day,Receiver,Address,Messages');
  expect(text).toContain("'=SUM(1)<U+202E>");
  expect(text).not.toContain('\u202E');
  create.mockRestore();
  click.mockRestore();
});

test('only fifty domains are shown, and it says so', async () => {
  const files = Array.from(
    { length: 52 },
    (_, number): Parameters<typeof source> => [
      `${number}.xml`,
      bytes(xml({ id: `${number}`, domain: `d${number}.example`, rows: [aligned] })),
    ],
  );
  const { root } = await render(files);
  expect(root.querySelectorAll('section[data-part="domain"]')).toHaveLength(50);
  expect(root.textContent).toContain('2 more domains are not shown');
});
