import { expect, test } from 'vitest';
import { analyze, blocking, decide, type Facts, period } from '../../src/analyze.ts';
import { ingest } from '../../src/ingest.ts';
import {
  aligned,
  bytes,
  day,
  type Options,
  type RowSpec,
  scenario,
  source,
  start,
  xml,
} from '../support/generate.ts';

async function facts(
  options: Options = {},
): Promise<{ facts: Facts; now: number; truth: Awaited<ReturnType<typeof scenario>>['truth'] }> {
  const { files, truth } = await scenario(options);
  const result = analyze(await ingest(files.map(({ name, data }) => source(name, data))));
  const found = result.domains[0];
  if (found === undefined) {
    throw new Error('no domain');
  }
  return { facts: found, now: found.end + 3600, truth };
}

const failing = (ip: string, count = 9): RowSpec => ({ ip, count, dkim: 'fail', spf: 'fail' });

test('every number is the one that the generator wrote', async () => {
  const { facts: found, truth } = await facts({ provider: true });
  expect(found.messages).toBe(truth.messages);
  expect(found.reports).toHaveLength(truth.reports);
  expect(found.receivers).toHaveLength(truth.receivers);
  for (const group of found.groups) {
    expect(group.messages, group.sender).toBe(truth.bySender[group.sender]?.messages);
    expect(group.aligned, group.sender).toBe(truth.bySender[group.sender]?.aligned);
  }
  expect(found.groups.map((group) => group.sender).sort()).toEqual(
    Object.keys(truth.bySender).sort(),
  );
});

test('a month of mail that all passes, with a forger spread over many addresses, is ready, and says how much was read', async () => {
  const { facts: found, now } = await facts();
  const answer = decide(found, now, 0);
  expect(answer.clear).toBe(true);
  expect(answer.title).toBe('270 messages of 5,625 in these reports would be refused');
  expect(answer.title).not.toMatch(/ready/i);
  expect(answer.covered).toBe('1 to 30 November 2026, 90 reports from 3 receivers, 5,625 messages');
  expect(answer.notes.join('\n')).toMatch(/Not in these reports: receivers that send none/);
  expect(answer.notes.join('\n')).toMatch(/Failing and not counted.*1 sender, 270 messages/);
});

test('a sender that signs as itself stops it, and the note says what to do', async () => {
  const { facts: found, now } = await facts({ provider: true });
  const answer = decide(found, now, 0);
  expect(answer.clear).toBe(false);
  expect(answer.title).toBe('900 messages of 6,255 in these reports would be refused');
  expect(answer.reasons).toEqual(['1 sender fails: provider.test']);
  const provider = found.groups.find((group) => group.sender === 'provider.test');
  expect(provider).toMatchObject({
    messages: 630,
    aligned: 0,
    failing: 630,
    hint: 'signs as provider.test: let it sign with example.com',
  });
});

test('a sender that appears on one day only still stops it when something passes for it', async () => {
  const { facts: found, now } = await facts({ provider: 13 });
  expect(decide(found, now, 0).clear).toBe(false);
});

test('a sender of which nothing passes, from one address on one day, is not counted but is named', async () => {
  const { facts: found, now } = await facts({
    extra: (_, number) => (number === 13 ? [failing('198.51.100.250')] : []),
  });
  const answer = decide(found, now, 0);
  expect(answer.clear).toBe(true);
  expect(answer.notes.join('\n')).toMatch(
    /Failing and not counted.*2 senders, 297 messages.*fixed first/,
  );
  expect(found.groups.find((group) => group.sender === '198.51.100.0/24, unknown')?.hint).toBe(
    'one address, nothing passes: is it yours? 1 of 30 days',
  );
});

test('one address that fails on most days stops it, and so does a network of which some mail passes', async () => {
  const every = await facts({ extra: () => [failing('198.51.100.250', 2)] });
  expect(decide(every.facts, every.now, 0).reasons.join()).toMatch(/198\.51\.100\.0\/24, unknown/);
  const half = await facts({
    extra: (_, number) => (number % 2 === 0 ? [failing('198.51.100.250', 2)] : []),
  });
  expect(decide(half.facts, half.now, 0).clear).toBe(true);
  const mixed = await facts({
    extra: (_, number) =>
      number === 3
        ? [
            failing('198.51.100.250', 2),
            { ...aligned, ip: '198.51.100.251', dkim: 'pass', dkimAuth: [], spfAuth: [] },
          ]
        : [],
  });
  expect(decide(mixed.facts, mixed.now, 0).clear).toBe(false);
});

test('thirteen days are not enough and fourteen are', async () => {
  const thirteen = await facts({ days: 13 });
  expect(decide(thirteen.facts, thirteen.now, 0).reasons[0]).toBe(
    'The reports cover 13 days and 14 days are needed',
  );
  const fourteen = await facts({ days: 14 });
  expect(decide(fourteen.facts, fourteen.now, 0).clear).toBe(true);
});

test('a day without any report is a gap', async () => {
  const skip = new Set(
    ['receiver-a.test', 'receiver-b.test', 'receiver-c.test'].map((receiver) => `${receiver}:5`),
  );
  const { facts: found, now } = await facts({ skip });
  expect(found.gaps).toHaveLength(1);
  const answer = decide(found, now, 0);
  expect(answer.clear).toBe(false);
  expect(answer.reasons.join()).toMatch(
    /1 gap without any report, the longest 24 hours after 5 November 2026/,
  );
});

test('a day that one receiver missed is covered by the others', async () => {
  const { facts: found, now } = await facts({ skip: new Set(['receiver-a.test:5']) });
  expect(found.gaps).toEqual([]);
  expect(decide(found, now, 0).clear).toBe(true);
});

test('one receiver is not enough, a receiver that reported for a short time does not count, and neither does little mail', async () => {
  const one = await facts({ receivers: ['receiver-a.test'] });
  expect(decide(one.facts, one.now, 0).reasons).toContain(
    '1 receiver reported for at least half of the period and 2 are needed',
  );
  const skip = new Set(Array.from({ length: 20 }, (_, number) => `receiver-b.test:${number}`));
  const brief = await facts({ receivers: ['receiver-a.test', 'receiver-b.test'], skip });
  expect(decide(brief.facts, brief.now, 0).reasons.join()).toMatch(/1 receiver reported/);
  const little = await facts({ days: 14, forger: false, extra: () => [] });
  const reduced = { ...little.facts, messages: 99 };
  expect(decide(reduced, little.now, 0).reasons).toContain(
    'Only 99 messages are in the reports and 100 are needed',
  );
});

test('a file that should hold reports and could not be read stops it, and is counted', async () => {
  const { facts: found, now } = await facts();
  expect(decide(found, now, 2).reasons).toEqual([
    '2 files that should hold reports could not be read',
  ]);
});

test('reports that are old are not an answer for today', async () => {
  const { facts: found } = await facts();
  expect(decide(found, found.end + 20 * day, 0).reasons).toEqual([
    'The newest report ends 20 days ago',
  ]);
});

test('a sender that is marked as not yours is left out, and the answer says so', async () => {
  const { facts: found, now } = await facts({ provider: true });
  const answer = decide(found, now, 0, new Set(['provider.test']));
  expect(answer.clear).toBe(true);
  expect(answer.notes.join('\n')).toMatch(
    /Left out because you said they are not yours: provider\.test/,
  );
  expect(blocking(found, new Set(['provider.test']))).toEqual([]);
});

test('when p=reject is already set the answer says so', async () => {
  const set = await facts({ spec: { p: 'reject' } });
  expect(decide(set.facts, set.now, 0).title).toBe(
    'p=reject is already set. 270 messages of 5,625 in these reports would be refused',
  );
  const bad = await facts({ spec: { p: 'reject' }, provider: true });
  expect(decide(bad.facts, bad.now, 0).title).toBe(
    'p=reject is already set. 900 messages of 6,255 in these reports would be refused',
  );
});

test('mail that fails with a reason that the receiver names is counted apart and does not stop it', async () => {
  const row = (reason: string): RowSpec => ({
    ...failing('198.51.100.60', 4),
    reason,
    dkimAuth: [{ domain: 'lists.example.net', result: 'pass' }],
  });
  for (const reason of ['mailing_list', 'trusted_forwarder', 'local_policy']) {
    const { facts: found, now } = await facts({ extra: () => [row(reason)] });
    expect(found.explained, reason).toBe(360);
    expect(decide(found, now, 0).clear, reason).toBe(true);
  }
  for (const reason of ['sampled_out', 'other']) {
    const { facts: found, now } = await facts({ extra: () => [row(reason)] });
    expect(found.explained, reason).toBe(0);
    expect(decide(found, now, 0).clear, reason).toBe(false);
  }
});

test('a pass for another domain is not aligned, and a pass of DKIM alone is', async () => {
  const { facts: found } = await facts({
    extra: (_, number) =>
      number === 0
        ? [
            {
              ip: '198.51.100.70',
              count: 6,
              dkim: 'pass',
              spf: 'fail',
              dkimAuth: [{ domain: 'example.com', result: 'pass' }],
              spfAuth: [{ domain: 'other.test', result: 'fail' }],
            },
          ]
        : [],
  });
  const group = found.groups.find((item) => item.sender === 'example.com');
  expect(group).toMatchObject({ messages: 18, aligned: 18, failing: 0 });
});

test('with a strict policy a subdomain is named for what it is', async () => {
  const { facts: found } = await facts({
    spec: { adkim: 's' },
    extra: () => [
      {
        ip: '198.51.100.80',
        count: 2,
        dkim: 'fail',
        spf: 'fail',
        dkimAuth: [{ domain: 'sub.example.com', result: 'pass' }],
      },
    ],
  });
  expect(found.groups.find((group) => group.sender === 'sub.example.com')?.hint).toBe(
    'signs as sub.example.com, and the policy asks for an exact match with example.com',
  );
});

test('a network that has both aligned and failing mail says so', async () => {
  const { facts: found, now } = await facts({
    extra: (_, number) =>
      number < 2
        ? [
            failing('198.51.100.90', 2),
            { ip: '198.51.100.91', count: 5, dkim: 'pass', spf: 'fail' },
          ]
        : [],
  });
  expect(decide(found, now, 0).clear).toBe(false);
  expect(
    found.groups.find((group) => group.sender === '198.51.100.0/24, unknown')?.alignedEver,
  ).toBe(true);
});

test('the percentage, days and addresses of a sender are counted', async () => {
  const { facts: found } = await facts({ provider: true });
  const forger = found.groups.find((group) => group.identity === 'none');
  expect(forger).toMatchObject({
    addresses: 10,
    addressMin: 27,
    addressMax: 27,
    days: 30,
    failingDays: 30,
    hint: '10 addresses, 27 to 27 each, nothing passes: likely forged',
  });
  expect(found.addressRows[0]).toMatchObject({ ip: '192.0.2.10' });
  expect(found.addressesTotal).toBe(13);
  expect(found.dayRows).toHaveLength(30);
  expect(found.dayRows[0]).toMatchObject({ reports: 3, failing: 3 * 10 });
});

test('a report is put on the day of the middle of its period, and each fact of the answer is kept', async () => {
  const text = bytes(
    xml({
      begin: start + 17 * 3600,
      end: start + 17 * 3600 + day,
      rows: [aligned],
    }),
  );
  const result = analyze(await ingest([source('x.xml', text)]));
  expect(result.domains[0]?.dayRows[0]?.day).toBe(Math.floor(start / day) + 1);
});

test('what the policy says is shown from the newest report, and a change is noticed', async () => {
  const sources = [
    source('a.xml', bytes(xml({ id: 'a', p: 'none', rows: [aligned] }))),
    source(
      'b.xml',
      bytes(
        xml({
          id: 'b',
          p: 'quarantine',
          begin: start + 2 * day,
          end: start + 3 * day,
          rows: [aligned],
        }),
      ),
    ),
  ];
  const found = analyze(await ingest(sources)).domains[0];
  expect(found).toMatchObject({ p: 'quarantine', policyChanged: true });
});

test('notes for periods of no length, long periods and testing mode', async () => {
  const sources = [
    source(
      'a.xml',
      bytes(
        xml({
          id: 'a',
          begin: start + 6 * day,
          end: start + 6 * day,
          rows: [aligned],
          style: 'rfc9990',
        }).replace('<testing>n', '<testing>y'),
      ),
    ),
    source('b.xml', bytes(xml({ id: 'b', begin: start, end: start + 5 * day, rows: [aligned] }))),
  ];
  const found = analyze(await ingest(sources)).domains[0];
  if (found === undefined) {
    throw new Error('no domain');
  }
  const notes = decide(found, start + 6 * day, 0).notes.join('\n');
  expect(notes).toMatch(/1 report covers more than two days/);
  expect(notes).toMatch(/1 report states a period of no length/);
  expect(notes).toMatch(/testing mode/);
});

test('several domains are kept apart, the one with most mail first', async () => {
  const result = analyze(
    await ingest([
      source(
        'a.xml',
        bytes(xml({ id: 'a', domain: 'example.org', rows: [{ ...aligned, count: 5 }] })),
      ),
      source('b.xml', bytes(xml({ id: 'b', domain: 'example.com', rows: [aligned] }))),
    ]),
  );
  expect(result.domains.map((found) => found.domain)).toEqual(['example.com', 'example.org']);
  expect(result.read).toBe(2);
});

test('no report is no answer', () => {
  expect(analyze({ reports: [], records: new Map(), files: [] }).domains).toEqual([]);
});

test('the period is written the way people say it', () => {
  const d = (year: number, month: number, date: number) => Date.UTC(year, month - 1, date) / 1000;
  expect(period(d(2026, 12, 1), d(2026, 12, 25))).toBe('1 to 24 December 2026');
  expect(period(d(2026, 12, 1), d(2026, 12, 2))).toBe('1 December 2026');
  expect(period(d(2026, 11, 20), d(2026, 12, 25))).toBe('20 November to 24 December 2026');
  expect(period(d(2025, 12, 20), d(2026, 1, 10))).toBe('20 December 2025 to 9 January 2026');
});

test('very large counts add up without loss', async () => {
  const found = analyze(
    await ingest([
      source(
        'a.xml',
        bytes(
          xml({
            rows: [
              { ...aligned, count: 999_999_999 },
              { ...aligned, ip: '192.0.2.11', count: 999_999_999 },
              { ...aligned, ip: '192.0.2.12', count: 999_999_999 },
            ],
          }),
        ),
      ),
    ]),
  ).domains[0];
  expect(found?.messages).toBe(2_999_999_997);
});

test('one report of a long period cannot make the time covered, nor a receiver that reported regularly', async () => {
  const { files } = await scenario({ receivers: ['receiver-a.test'], days: 14 });
  const forged = bytes(
    xml({ id: 'f', org: 'receiver-z.test', begin: start, end: start + 60 * day, rows: [aligned] }),
  );
  const result = analyze(
    await ingest([
      ...files.map(({ name, data }) => source(name, data)),
      source('forged.xml', forged),
    ]),
  );
  const found = result.domains[0];
  if (found === undefined) {
    throw new Error('no domain');
  }
  expect(found.longPeriods).toBe(1);
  expect(found.span).toBe(14 * day - 1);
  const answer = decide(found, found.end + 3600, 0);
  expect(answer.reasons).toContain(
    '1 receiver reported for at least half of the period and 2 are needed',
  );
  expect(answer.notes.join('\n')).toMatch(
    /1 report covers more than two days, so they do not count as time covered/,
  );
});

test('only reports of a long period cover no time at all', async () => {
  const result = analyze(
    await ingest([
      source(
        'a.xml',
        bytes(xml({ id: 'a', begin: start, end: start + 30 * day, rows: [aligned] })),
      ),
    ]),
  );
  const found = result.domains[0];
  expect(found?.span).toBe(0);
  expect(decide(found ?? fail(), start + 31 * day, 0).reasons[0]).toBe(
    'The reports cover 0 hours and 14 days are needed',
  );
});

function fail(): never {
  throw new Error('no domain');
}

test('the time to analyze grows with the number of records, not with its square', async () => {
  const report = analyze(await ingest([source('a.xml', bytes(xml({ rows: [aligned] })))]));
  const info = report.domains[0]?.reports[0];
  if (info === undefined) {
    throw new Error('no report');
  }
  const run = (count: number) => {
    const records = new Map(
      Array.from({ length: count }, (_, number) => [
        `k${number}`,
        {
          domain: 'example.com',
          day: 20_000 + (number % 30),
          org: 'a',
          ip: `10.${number >> 8}.${number & 255}.1`,
          network: 'x',
          sender: `s${number % 50}.test`,
          identity: 'dkim' as const,
          count: 1,
          aligned: true,
          explained: false,
          dkim: 'pass',
          spf: 'pass',
          disposition: 'none',
          reasons: '',
          headerFrom: 'example.com',
          envelopeFrom: '',
          dkimAuth: '',
          spfAuth: '',
        },
      ]),
    );
    const started = performance.now();
    analyze({ reports: [info], records, files: [] });
    return performance.now() - started;
  };
  run(2000);
  const best = (count: number) => Math.min(...Array.from({ length: 9 }, () => run(count)));
  const small = best(15_000);
  const large = best(60_000);
  expect(large / small).toBeLessThan(10);
});
