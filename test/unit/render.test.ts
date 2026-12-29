import { expect, test, vi } from 'vitest';
import { analyze } from '../../src/analyze.ts';
import { ingest } from '../../src/ingest.ts';
import { type Choices, show } from '../../src/render.ts';
import { aligned, bytes, scenario, source, xml } from '../support/generate.ts';

async function render(
  files: Parameters<typeof source>[],
): Promise<{ root: HTMLElement; choices: Choices }> {
  const root = document.createElement('div');
  document.body.append(root);
  const choices: Choices = new Map();
  const result = analyze(await ingest(files.map((args) => source(...args))));
  show(root, result, choices, Math.floor(Date.now() / 1000));
  return { root, choices };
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

test('a sender is marked as not yours with the checkbox, and the answer follows', async () => {
  const { files } = await scenario({
    provider: true,
    from: Math.floor(Date.now() / 1000 / 86400) * 86400 - 31 * 86400,
  });
  const { root, choices } = await render(
    files.map(({ name, data }): Parameters<typeof source> => [name, data]),
  );
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('stopped');
  const box = root.querySelector<HTMLInputElement>('input[aria-label="Not mine: provider.test"]');
  box?.focus();
  box?.click();
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('ready');
  expect(choices.get('example.com')?.has('provider.test')).toBe(true);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Not mine: provider.test');
  root.querySelector<HTMLInputElement>('input[aria-label="Not mine: provider.test"]')?.click();
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('stopped');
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
