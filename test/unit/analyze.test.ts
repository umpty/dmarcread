import { expect, test } from 'vitest';
import { analyze, type Facts, period } from '../../src/analyze.ts';
import { decide, newChoices, rareMail } from '../../src/answer.ts';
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
          sender: 'one.test',
          identity: 'dkim' as const,
          count: 1,
          aligned: number % 10 !== 0,
          explained: false,
          end: 0,
          ownFailed: false,
          odd: false,
          mode: 'rr',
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
  const best = (count: number) => Math.min(...Array.from({ length: 5 }, () => run(count)));
  const small = best(10_000);
  const large = best(100_000);
  expect(large / small).toBeLessThan(50);
  expect(run(200_000)).toBeLessThan(30_000);
}, 300_000);

const answerOf = (
  found: Facts,
  now: number,
  unread: readonly string[] = [],
  choices = newChoices(),
) => decide(found, now, unread, choices);

test('thirteen days are not enough and fourteen are', async () => {
  const thirteen = await facts({ days: 13 });
  expect(answerOf(thirteen.facts, thirteen.now).steps[0]).toMatchObject({
    text: 'The reports cover 13 days and 14 days are the least',
    action: 'Save the report mails of 1 more days into the folder and read it again.',
  });
  const fourteen = await facts({ days: 14 });
  expect(answerOf(fourteen.facts, fourteen.now).steps).toEqual([]);
});

test('a gap of more than three days is named with what to do, a shorter one is not a gap', async () => {
  const receivers = ['receiver-a.test', 'receiver-b.test', 'receiver-c.test'];
  const skip = (from: number, to: number) =>
    new Set(
      receivers.flatMap((receiver) =>
        Array.from({ length: to - from + 1 }, (_, index) => `${receiver}:${from + index}`),
      ),
    );
  const short = await facts({ skip: skip(5, 7) });
  expect(answerOf(short.facts, short.now).steps).toEqual([]);
  const long = await facts({ skip: skip(5, 9) });
  expect(long.facts.gaps).toHaveLength(1);
  const step = answerOf(long.facts, long.now).steps[0];
  expect(step?.text).toBe(
    '1 stretch of more than 3 days without any report, the longest 5 days after 5 November 2026',
  );
  expect(step?.action).toBe(
    'If your domain sent no mail then, nothing is missing: choose a period that starts after it. If reports are missing, add them to the folder.',
  );
});

test('a day that one receiver missed is covered by the others', async () => {
  const { facts: found, now } = await facts({ skip: new Set(['receiver-a.test:5']) });
  expect(found.gaps).toEqual([]);
  expect(answerOf(found, now).steps).toEqual([]);
});

test('one receiver is not enough, a receiver that reported for a short time does not count', async () => {
  const one = await facts({ receivers: ['receiver-a.test'] });
  expect(answerOf(one.facts, one.now).steps[0]?.text).toBe(
    '1 receiver reported on at least half of the days with reports and 2 are needed',
  );
  const skip = new Set(Array.from({ length: 20 }, (_, number) => `receiver-b.test:${number}`));
  const brief = await facts({ receivers: ['receiver-a.test', 'receiver-b.test'], skip });
  expect(answerOf(brief.facts, brief.now).steps[0]?.text).toMatch(/^1 receiver reported/);
});

test('little mail is enough when it covers sixty days, and not when it covers fourteen', async () => {
  const little = await facts({ days: 14, forger: false });
  const few = { ...little.facts, messages: 99, aligned: 99 };
  expect(answerOf(few, little.now).steps[0]?.text).toBe(
    'Only 99 messages of yours pass in 14 days: too few to see every sender',
  );
  const regular = little.facts.receivers.map((receiver) => ({ ...receiver, covered: 61 * day }));
  const long = { ...little.facts, messages: 30, aligned: 30, span: 61 * day, receivers: regular };
  expect(answerOf(long, little.now).steps).toEqual([]);
  const short = { ...little.facts, messages: 29, aligned: 29, span: 61 * day, receivers: regular };
  expect(answerOf(short, little.now).steps[0]?.text).toMatch(/^Only 29 messages of yours pass/);
});

test('a file that should hold reports and could not be read is named, and so is an old report', async () => {
  const { facts: found, now } = await facts();
  const unread = answerOf(found, now, ['a.zip', 'b.zip', 'c.zip', 'd.zip']);
  expect(unread.steps).toEqual([
    {
      text: '4 files that should hold reports could not be read: a.zip, b.zip, c.zip and more',
      action: 'Open the list of files below, then repair or remove them. Save mails as .eml.',
    },
  ]);
  expect(answerOf(found, found.end + 20 * day).steps[0]).toMatchObject({
    text: 'The newest report ends 20 days ago',
  });
});

test('mail that a receiver explains with a list or a forwarder is counted as refused and kept apart, a local policy is failing', async () => {
  const row = (reason: string): RowSpec => ({
    ...failing('198.51.100.60', 4),
    reason,
    dkimAuth: [{ domain: 'lists.example.net', result: 'pass' }],
  });
  for (const reason of ['mailing_list', 'trusted_forwarder']) {
    const { facts: found, now } = await facts({ extra: () => [row(reason)] });
    expect(found.explained, reason).toBe(360);
    const answer = answerOf(found, now);
    expect(
      answer.senders.find((view) => view.group.sender === 'lists.example.net')?.open,
      reason,
    ).toBe(true);
  }
  for (const reason of ['local_policy', 'sampled_out', 'other']) {
    const { facts: found } = await facts({ extra: () => [row(reason)] });
    expect(found.explained, reason).toBe(0);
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
  expect(found.groups.find((item) => item.sender === 'example.com')).toMatchObject({
    messages: 18,
    aligned: 18,
    failing: 0,
  });
});

test('the days, addresses and failing days of a sender are counted', async () => {
  const { facts: found } = await facts({ provider: true });
  const forger = found.groups.find((group) => group.identity === 'none');
  expect(forger).toMatchObject({
    addresses: 10,
    days: 30,
    failingDays: 30,
    failing: 270,
    addressList: expect.arrayContaining([
      expect.objectContaining({ ip: expect.stringMatching(/^203\.0\.113\./) }),
    ]),
  });
  expect(found.addressRows[0]).toMatchObject({ ip: '192.0.2.10' });
  expect(found.addressesTotal).toBe(13);
  expect(found.dayRows).toHaveLength(30);
  expect(found.dayRows[0]).toMatchObject({ reports: 3, failing: 3 * 10 });
});

test('periods of no length, long periods and testing mode are doubts of the answer', async () => {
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
    source(
      'b.xml',
      bytes(xml({ id: 'b', p: 'quarantine', begin: start, end: start + 5 * day, rows: [aligned] })),
    ),
  ];
  const found = analyze(await ingest(sources)).domains[0];
  if (found === undefined) {
    throw new Error('no domain');
  }
  const doubts = answerOf(found, start + 6 * day)
    .doubts.map((doubt) => doubt.text)
    .join('\n');
  expect(doubts).toMatch(/1 report cover more than two days, so they do not count as time covered/);
  expect(doubts).toMatch(/1 report state a period of no length/);
  expect(doubts).toMatch(/testing mode/);
  expect(doubts).toMatch(/policy changed/);
});

test('the choices of the user change the answer and the first line keeps counting what was ticked', async () => {
  const { facts: found, now } = await facts({ provider: true });
  const choices = newChoices();
  expect(answerOf(found, now, [], choices).state).toBe('decide');
  choices.decided.set('provider.test', 'notMine');
  choices.decided.set('203.0.113.0/24, unknown', 'notMine');
  for (const index of rareMail.keys()) {
    choices.rare.add(index);
  }
  const answer = answerOf(found, now, [], choices);
  expect(answer.state).toBe('ready');
  expect(answer.line).toBe(
    '900 of 6,255 messages in these reports would be refused, 900 of them from senders you decided about',
  );
  expect(answer.title).toBe('Ready for p=reject, if the 2 senders you ticked are not yours');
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
  expect(answerOf(found, found.end + 3600).steps.map((step) => step.text)).toContain(
    '1 receiver reported on at least half of the days with reports and 2 are needed',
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
  expect(answerOf(found ?? fail(), start + 31 * day).steps[0]?.text).toBe(
    'The reports cover 0 hours and 14 days are the least',
  );
});

function fail(): never {
  throw new Error('no domain');
}

test('a chosen period leaves out older reports and says so', async () => {
  const { files } = await scenario({ days: 40 });
  const data = await ingest(files.map(({ name, data: bytes }) => source(name, bytes)));
  const month = analyze(data, 30).domains[0];
  const all = analyze(data, 0).domains[0];
  expect(month?.droppedOld).toBe(30);
  expect(all?.droppedOld).toBe(0);
  expect(month?.reports).toHaveLength(90);
  expect(month?.available).toBe(40);
});

test('a pause of eleven hours between two reports is no gap, and one of thirteen hours is', async () => {
  const report = (id: string, begin: number, end: number) =>
    source(`${id}.xml`, bytes(xml({ id, begin, end, rows: [aligned] })));
  const hours = (count: number) => count * 3600;
  const close = analyze(
    await ingest([
      report('a', start, start + day),
      report('b', start + day + hours(11), start + 2 * day + hours(11)),
    ]),
  ).domains[0];
  expect(close?.gaps).toEqual([]);
  const far = analyze(
    await ingest([
      report('a', start, start + day),
      report('b', start + day + hours(13), start + 2 * day + hours(13)),
    ]),
  ).domains[0];
  expect(far?.gaps).toHaveLength(1);
});
