import { expect, test, vi } from 'vitest';
import { analyzeViews } from '../../src/analyze.ts';
import type { Choices } from '../../src/answer.ts';
import { ingest } from '../../src/ingest.ts';
import { type State, show } from '../../src/render.ts';
import { aligned, bytes, scenario, source, xml } from '../support/generate.ts';
import { now, sets } from '../support/sets.ts';

async function renderSet(key: string): Promise<Awaited<ReturnType<typeof render>>> {
  const files = sets[key] ?? [];
  return render(
    files.map(
      ([name, text]): Parameters<typeof source> => [
        name,
        Uint8Array.from(new TextEncoder().encode(text)),
      ],
    ),
    now,
  );
}

async function render(
  files: Parameters<typeof source>[],
  at = Math.floor(Date.now() / 1000),
): Promise<{ root: HTMLElement; choices: Map<string, Choices>; state: State }> {
  const root = document.createElement('div');
  document.body.append(root);
  const views = analyzeViews(await ingest(files.map((args) => source(...args))));
  const state: State = { days: views[0]?.days ?? 0, choices: new Map() };
  show(root, views, state, at);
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
  const records = root.querySelector('[aria-label="Records"]')?.closest('[data-part="block"]');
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
    [...(root.querySelectorAll('[data-part="senders"] > li') ?? [])].find((row) =>
      row.textContent?.startsWith(name),
    )?.textContent ?? '';
  expect(cells('example.com')).toContain('(0.1 %)');
  expect(cells('late.example.com')).toContain('(0.1 %)');
});

test('a sender is decided with the keys, and the answer follows', async () => {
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
  const radio = (label: string) =>
    root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  radio('Not mine: provider.test')?.focus();
  radio('Not mine: provider.test')?.click();
  expect(choices.get('example.com')?.decided.get('provider.test')).toBe('notMine');
  expect(root.querySelector('[data-part="line"]')?.textContent).toBe(
    '900 of 6,255 messages in these reports would be refused, 630 of them from senders you decided about',
  );
  expect(document.activeElement?.getAttribute('data-key')).toBe('notMine-provider.test');
  radio('Not mine: 203.0.113.0/24, unknown')?.click();
  expect(state()).toBe('rare');
  radio('Still to do: provider.test')?.click();
  expect(state()).toBe('repair');
});

test('the second question is shown when a sender that looks like yours is not mine, and a new choice clears the answer to it', async () => {
  const { root, choices } = await renderSet('15 strict, From subdomain signed by main domain');
  const radio = (label: string) =>
    root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(root.querySelector('[data-part="ask"]')).toBeNull();
  radio('Not mine: example.com')?.click();
  const ask = root.querySelector('[data-part="ask"]');
  expect(ask?.textContent).toContain(
    'Ask again: it is under your own domain. I am sure it is not mine',
  );
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('decide');
  root.querySelector<HTMLInputElement>('input[aria-label^="I am sure"]')?.click();
  expect(choices.get('example.com')?.sure.has('example.com')).toBe(true);
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('rare');
  radio('Not repaired or not sure: example.com')?.click();
  expect(choices.get('example.com')?.sure.has('example.com')).toBe(false);
  radio('Not mine: example.com')?.click();
  expect(root.querySelector('[data-part="verdict"]')?.getAttribute('data-state')).toBe('decide');
});

test('the doubts are on the page, each with its step', async () => {
  const { root } = await renderSet(
    '20 receiver reuses its report id for a second part, that part has the failures',
  );
  const doubts = root.querySelector('[data-part="doubts"]');
  expect(doubts?.textContent).toContain('share an id with another report and hold other contents');
  expect(doubts?.textContent).toContain('remove it from the folder and read again.');
});

test('the focus stays on the box that was ticked and on the button of the period', async () => {
  const { root } = await renderSet('01 control, all aligned');
  const box = root.querySelector<HTMLInputElement>('[data-key="rare-2"]');
  box?.focus();
  box?.click();
  expect(document.activeElement?.getAttribute('data-key')).toBe('rare-2');
  expect(root.querySelector<HTMLInputElement>('[data-key="rare-2"]')?.checked).toBe(true);
  const button = root.querySelector<HTMLButtonElement>('[data-key="period-0"]');
  button?.focus();
  button?.click();
  expect(document.activeElement?.getAttribute('data-key')).toBe('period-0');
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
  const records = root.querySelector('[aria-label="Records"]')?.closest('[data-part="block"]');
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

test('every address of a sender is on the page with its numbers, and so are the first and last day it failed', async () => {
  const { root } = await renderSet('N07 own web shop behind a busier stranger in the same /24');
  const rows = [...root.querySelectorAll('[data-part="addresses"] li')].map(
    (item) => item.textContent,
  );
  expect(rows).toHaveLength(9);
  expect(rows.join('\n')).toContain('198.51.100.40: 18 messages, 2026-12-07 to 2026-12-07');
  expect(root.querySelector('[data-part="when"]')?.textContent).toMatch(
    /^Refused from 2026-11-28 to 2026-12-27/,
  );
});

test('repaired without a pass after the failure says it was not seen yet, and the page waits', async () => {
  const { root } = await renderSet(
    'P01 service "repaired" by the owner on 20 Dec, still failing yesterday, nothing passes since',
  );
  const radio = (label: string) =>
    root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(radio('Repaired, not seen yet: invoice.test')).not.toBeNull();
  radio('Repaired, not seen yet: invoice.test')?.click();
  const verdict = root.querySelector('[data-part="verdict"]');
  expect(verdict?.getAttribute('data-state')).toBe('wait');
  expect(verdict?.textContent).toContain('Wait for the next reports');
});

test('a bundle asks whether any of the networks is yours and has no repaired key', async () => {
  const { root } = await renderSet(
    'P03 own invoices, 6 messages once, between 60 forged networks with 15 each',
  );
  const text = root.textContent ?? '';
  expect(text).toMatch(/Is any of these \d+ networks yours\?/);
  expect(root.querySelector('input[aria-label^="None of them is mine"]')).not.toBeNull();
  expect(
    root.querySelector('input[aria-label^="Repaired"][aria-label$="networks that never pass"]'),
  ).toBeNull();
});

test('every address of a large sender is drawn on the page, not only the first fifty', async () => {
  const { root } = await renderSet(
    'P09 one stranger network of 70 addresses in a /24 with the own shop as the smallest',
  );
  expect(root.querySelectorAll('[data-part="addresses"] li')).toHaveLength(71);
});

test("a sender with other passing mail gets the question and the two choices, and the page names the statement as the user's own", async () => {
  const { root } = await renderSet(
    'R1 invoices from the own server fail on 1 December, only other mail of that server passes later',
  );
  expect(root.querySelector('[data-part="mixed"]')?.textContent).toMatch(
    /^Other mail from here passes/,
  );
  const label = (text: string) => root.querySelector(`input[aria-label^="${text}"]`);
  expect(label('Repaired, I tested it')).not.toBeNull();
  expect(label('Not repaired or not sure')).not.toBeNull();
  expect(label('Repaired, passing since')).toBeNull();
});
