import { expect, test } from 'vitest';
import { analyze, type Facts } from '../../src/analyze.ts';
import { type Answer, type Choices, decide, newChoices, rareMail } from '../../src/answer.ts';
import { ingest } from '../../src/ingest.ts';
import { now, sets } from '../support/sets.ts';

const clock = Math.floor(now);

function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  return [...text].every((character) => character.charCodeAt(0) < 256)
    ? Uint8Array.from(text, (character) => character.charCodeAt(0))
    : new TextEncoder().encode(text);
}

async function run(
  key: string,
  options: { days?: number; choices?: Choices } = {},
): Promise<{ facts: Facts; answer: Answer; unread: string[] }> {
  const files = sets[key];
  if (files === undefined) {
    throw new Error(`no set ${key}`);
  }
  const data = await ingest(
    files.map(([name, text]) => {
      const data = bytesOf(text);
      return { name, size: data.length, read: async () => data };
    }),
  );
  const result = analyze(data, options.days ?? 30);
  const facts = result.domains[0];
  if (facts === undefined) {
    throw new Error('no domain');
  }
  const unread = result.files.filter((file) => file.status === 'failed').map((file) => file.name);
  return { facts, answer: decide(facts, clock, unread, options.choices), unread };
}

const find = (answer: Answer, sender: string) => {
  const view = answer.senders.find((item) => item.group.sender === sender);
  if (view === undefined) {
    throw new Error(
      `no sender ${sender} in ${answer.senders.map((item) => item.group.sender).join(' | ')}`,
    );
  }
  return view;
};

function decided(
  entries: Record<string, 'repaired' | 'tested' | 'notMine' | 'todo'>,
  sure: string[] = [],
  rare = true,
): Choices {
  const choices = newChoices();
  for (const [sender, choice] of Object.entries(entries)) {
    choices.decided.set(sender, choice);
  }
  for (const sender of sure) {
    choices.sure.add(sender);
  }
  if (rare) {
    for (const index of rareMail.keys()) {
      choices.rare.add(index);
    }
  }
  return choices;
}

const asking = ['02', '03', '04', '05', '06', '21', '26'];

test('every sender with refused mail is asked about, whatever its pattern', async () => {
  for (const key of asking) {
    const name = Object.keys(sets).find((item) => item.startsWith(key)) ?? '';
    const { answer } = await run(name);
    expect(answer.state, name).toBe('decide');
    expect(answer.title, name).not.toMatch(/ready/i);
    expect(
      answer.senders.some((view) => view.kind === 'refused' && view.open),
      name,
    ).toBe(true);
  }
});

test('the first line counts the refused mail, also of a failing server that has passing mail', async () => {
  const shop = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  expect(shop.answer.line).toBe('45,000 of 49,500 messages in these reports would be refused');
  const mixed = await run('05 own server aligned, on 10 days its signature fails (same address)');
  expect(mixed.answer.line).toBe('3,000 of 7,500 messages in these reports would be refused');
  const unknown = mixed.answer.senders.find(
    (view) => view.group.identity === 'none' && view.refused > 0,
  );
  expect(unknown?.strong).toBe('the same address also sends mail that passes');
});

test('a failed signature of the own domain marks the sender as probably yours', async () => {
  const { answer } = await run('06 invoicing broken key: own signature fails, once');
  expect(answer.senders.find((item) => item.refused > 0)?.strong).toBe(
    'a signature with your domain is on it and failed',
  );
});

test('nothing says likely forged, and nothing tells to sign without saying whose it is', {
  timeout: 180_000,
}, async () => {
  for (const key of Object.keys(sets)) {
    const { answer } = await run(key);
    expect(JSON.stringify(answer), key).not.toMatch(/likely forged/);
    for (const view of answer.senders) {
      expect(`${view.text} ${view.action}`, key).not.toMatch(/^let it sign/);
    }
  }
});

test('not mine for a sender under the own domain needs a second answer, and the yes names the decisions', async () => {
  const key = '15 strict, From subdomain signed by main domain';
  const first = await run(key, { choices: decided({ 'example.com': 'notMine' }) });
  expect(first.answer.state).toBe('decide');
  const sure = await run(key, { choices: decided({ 'example.com': 'notMine' }, ['example.com']) });
  expect(sure.answer.state).toBe('ready');
  expect(sure.answer.title).toMatch(/^Ready for p=reject, if the 1 sender you ticked is not yours/);
  expect(sure.answer.line).toMatch(/of them from senders you decided about/);
});

test('not mine and repaired with proof are both named in the yes, and a sender still to do is never a yes', async () => {
  const key = '41 small company with list and service';
  const { answer } = await run(key);
  const entries: Record<string, 'notMine'> = {};
  for (const view of answer.senders.filter((item) => item.kind === 'refused')) {
    entries[view.group.sender] = 'notMine';
  }
  const sure = answer.senders.filter((item) => item.strong !== '').map((item) => item.group.sender);
  const done = await run(key, { choices: decided(entries, sure) });
  expect(done.answer.title).toMatch(
    /^Ready for p=reject, if the \d senders you ticked are not yours/,
  );
  const proof = await run('18 service failed until day 9, fixed after', {
    choices: decided({ 'invoice.test': 'repaired' }),
  });
  expect(proof.answer.title).toBe(
    'Ready for p=reject, if the 1 sender you marked as repaired is repaired',
  );
  const todo = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes', {
    choices: decided({ '198.51.100.0/24, unknown': 'todo' }),
  });
  expect(todo.answer.state).toBe('repair');
});

test('repaired is offered with a date only when mail of the sender passed after its last failure, and then it is the date of the first pass', async () => {
  const fixed = await run('18 service failed until day 9, fixed after');
  const view = find(fixed.answer, 'invoice.test');
  expect(view.proposed).toBe('2026-12-08');
  expect(view.passed).toBe(3000);
  expect(view.dates).toBe('2026-11-28 to 2026-12-07');
  const never = await run(
    'P01 service "repaired" by the owner on 20 Dec, still failing yesterday, nothing passes since',
    {
      choices: decided({ 'invoice.test': 'repaired' }),
    },
  );
  const stuck = find(never.answer, 'invoice.test');
  expect(stuck.proposed).toBe('');
  expect(stuck.passed).toBe(0);
  expect(never.answer.state).toBe('wait');
  expect(never.answer.title).toBe(
    'Wait for the next reports: no mail of 1 sender you marked as repaired has passed yet',
  );
  expect(never.answer.title).not.toMatch(/ready/i);
});

test('the date of the repair is after the end of the last report with a failure, also for weekly reports', async () => {
  const { answer } = await run(
    'P10 weekly reports of one receiver, service failed until the end of the last week',
  );
  const view = find(answer, 'invoice.test');
  expect(view.proposed).toBe('');
  expect(view.dates.split(' to ')[1]).toBe('2026-12-25');
});

test('the list of mail that is sent rarely has to be ticked before a yes', async () => {
  const clean = await run('01 control, all aligned', { choices: decided({}, [], false) });
  expect(clean.answer.state).toBe('rare');
  const ticked = await run('01 control, all aligned', { choices: decided({}) });
  expect(ticked.answer.state).toBe('ready');
  expect(ticked.answer.title).toBe('Ready for p=reject, as far as these reports show');
  expect(ticked.answer.runs).toBe('The reports run from 28 November to 27 December 2026');
});

test('a second report with the same id and other contents counts as a report of its own, and the doubt says what to do', async () => {
  const { facts, answer } = await run(
    '20 receiver reuses its report id for a second part, that part has the failures',
  );
  expect(facts.conflicts.length).toBe(30);
  expect(answer.state).toBe('decide');
  expect(answer.doubts[0]?.text).toMatch(/share an id with another report and hold other contents/);
  expect(answer.doubts[0]?.action).toMatch(/remove it from the folder/);
  const forged = await run(
    '27 forged earlier-named report with the id of the only report that shows the failure',
  );
  expect(forged.facts.conflicts).toHaveLength(1);
  expect(forged.answer.line).toMatch(/^40 of 4,560 messages/);
});

test('a local policy of a receiver is failing mail and the sender is asked about', async () => {
  const { answer } = await run('07 failing service, receivers write local_policy on it');
  expect(answer.line).toBe('4,500 of 9,000 messages in these reports would be refused');
  expect(find(answer, 'invoice.test').open).toBe(true);
  expect(answer.doubts.map((doubt) => doubt.text).join(' ')).toMatch(
    /local policy for 4,500 messages/,
  );
});

test('when most receivers state strict alignment, reports that state relaxed do not count in the figure, and say so', async () => {
  const { facts, answer } = await run(
    '14 policy strict since last day, service signs with subdomain, sent until day 28',
  );
  expect(facts.droppedMode).toBe(87);
  expect(answer.state).toBe('evidence');
  expect(answer.line).toBe('0 of 150 messages in these reports would be refused');
  expect(answer.doubts.map((doubt) => doubt.text).join(' ')).toMatch(
    /87 reports state another alignment than most receivers/,
  );
});

test('a field that is not stated says nothing, and one strange report cannot change the alignment', async () => {
  const silent = await run(
    'N04 strict record, two receivers leave adkim and aspf out, only the third sees the failing service',
  );
  expect(silent.facts.droppedMode).toBe(0);
  expect(silent.facts.adkim).toBe('s');
  expect(find(silent.answer, 'invoice.test').inPeriod).toBe(750);
  const stranger = await run('N15 one report of a stranger with strict alignment, newest of all');
  expect(stranger.facts.droppedMode).toBe(1);
  expect(stranger.facts.adkim).toBe('r');
  expect(stranger.answer.steps).toEqual([]);
});

test('days without mail are no gap, also for weekdays only and after a holiday, and each step says what to do', async () => {
  for (const key of [
    '16 no mail in weekends (no reports then)',
    'N09 weekday mail only, 30 days',
    'N10 weekday mail only, 60 days',
  ]) {
    const { answer } = await run(key, { days: key.startsWith('N10') ? 60 : 30 });
    expect(answer.steps.map((step) => step.text).join(' '), key).not.toMatch(/stretch|gap/);
    expect(answer.state, key).toBe('rare');
  }
  const holiday = await run('N11 closed for ten days over a holiday', { days: 0 });
  expect(holiday.answer.steps[0]?.text).toMatch(
    /^1 stretch of more than 3 days without any report, the longest 10 days/,
  );
  expect(holiday.answer.steps[0]?.action).toMatch(
    /If your domain sent no mail then, nothing is missing/,
  );
});

test('a small domain gets one step that it can do, with how long to go on', async () => {
  const small = await run('17 small domain, 2 messages a day, 60 total');
  expect(small.answer.steps).toHaveLength(1);
  expect(small.answer.steps[0]?.text).toBe(
    'Only 60 messages of yours pass in 30 days: too few to see every sender',
  );
  expect(small.answer.steps[0]?.action).toMatch(
    /at this rate 100 messages are reached in about 20 more days, until about 20\d\d-\d\d-\d\d\./,
  );
  expect(small.answer.steps[0]?.action).toMatch(
    /Or send a test mail from each program you use now, use p=quarantine for a month/,
  );
  const tiny = await run(
    'N12 very small: one mail every fifth day to two receivers, 90 days, all pass',
  );
  expect(tiny.answer.steps).toHaveLength(1);
  const longer = await run(
    'N12 very small: one mail every fifth day to two receivers, 90 days, all pass',
    { days: 0 },
  );
  expect(longer.answer.steps).toEqual([]);
});

test('no own mail at all is said so, and not counted as evidence', async () => {
  const { answer } = await run('N06 no own mail in the reports at all, only forged');
  expect(answer.steps[0]?.text).toBe('Not one message of yours passes in these reports');
});

test('a sender that was repaired is not concluded clean by the page, the user decides, with the dates and the stream', async () => {
  for (const [key, sender, first, last] of [
    [
      'N01 invoices from the own server address fail on day 3, other mail of that server passes daily',
      '192.0.2.0/24, unknown',
      '2026-12-01',
      '2026-12-01',
    ],
    [
      'N02 newsletter service passes daily, its monthly campaign fails on day 5',
      'newsletter.test',
      '2026-12-03',
      '2026-12-03',
    ],
    [
      'N18 quarterly statement, repaired group by a different stream of a subdomain',
      'payroll.test',
      '2026-11-30',
      '2026-11-30',
    ],
  ] as const) {
    const { answer } = await run(key);
    const view = find(answer, sender);
    expect(view.open, key).toBe(true);
    expect(view.dates, key).toBe(`${first} to ${last}`);
    expect(answer.state, key).toBe('decide');
    const repaired = await run(key, { choices: decided({ [sender]: 'tested' }, [sender]) });
    expect(repaired.answer.title, key).toMatch(
      /^Ready for p=reject, if the 1 sender you say you tested is repaired \(your own statement\)/,
    );
    expect(find(repaired.answer, sender).proposed, key).toBe('');
    expect(find(repaired.answer, sender).proof, key).toBe('mixed');
    expect(find(repaired.answer, sender).mixed, key).toMatch(
      /^Other mail from here passes \(\d[\d,]* messages since 20\d\d-\d\d-\d\d\)\. These [\d,]+ messages did not: what were they\? Days: 20\d\d-\d\d-\d\d/,
    );
  }
  const quarterly = await run(
    'N18 quarterly statement, repaired group by a different stream of a subdomain',
  );
  expect(find(quarterly.answer, 'payroll.test').stream).toBe(
    'From pay.example.com; signed by payroll.test; envelope example.com',
  );
});

test('a sender that fails outside the period stays in the list with its dates, and the figure says what is outside', async () => {
  const { answer } = await run(
    'N03 invoices on 27 October and 27 November fail, window is 28 Nov to 27 Dec',
  );
  const view = find(answer, 'invoice.test');
  expect(view).toMatchObject({
    open: true,
    inPeriod: 0,
    outside: 480,
    dates: '2026-10-27 to 2026-11-27',
  });
  expect(answer.state).toBe('decide');
  expect(answer.line).toBe(
    '0 of 4,500 messages in these reports would be refused, and 480 more outside this period',
  );
  const all = await run(
    'N03 invoices on 27 October and 27 November fail, window is 28 Nov to 27 Dec',
    { days: 0 },
  );
  expect(find(all.answer, 'invoice.test').inPeriod).toBe(480);
});

test('every failed own signature has one text: what it can be, how to tell, and a step for each', async () => {
  for (const key of [
    'N05 own newsletter with a broken key: own signature fails, SPF passes for the service',
    'P02 own newsletter, broken key, service sends from four addresses',
    '10 mailing list, no reason given',
  ]) {
    const { answer } = await run(key);
    const view = answer.senders.find((item) => item.group.ownFailed && item.refused > 0);
    expect(view?.text, key).toMatch(/^Your own signature is on this mail and failed/);
    expect(view?.action, key).toMatch(
      /^Is .+ a service you use\? If yes, it is your own service with a wrong key: check its DKIM record, the key and the selector, and send again\. If no, it is a mailing list or a forwarder that changed the mail on the way/,
    );
    expect(JSON.stringify(answer), key).not.toMatch(
      /cannot repair|can not repair|Probably a mailing list/i,
    );
  }
});

test('many networks that never pass and send little are one decision, with the list to see', async () => {
  const { answer } = await run('N13 ordinary company forged from 60 networks');
  const bundled = answer.senders.filter((view) => view.members.length > 0);
  expect(bundled).toHaveLength(1);
  expect(answer.senders.length).toBeLessThan(8);
  expect(bundled[0]?.group.sender).toMatch(/^\d+ networks that never pass$/);
  expect(bundled[0]?.group.addresses).toBeGreaterThan(30);
  const label = bundled[0]?.group.sender ?? '';
  const done = await run('N13 ordinary company forged from 60 networks', {
    choices: decided({ [label]: 'notMine' }),
  });
  expect(done.answer.state).toBe('ready');
});

test('a sender of the owner behind a busier stranger in the same network shows all addresses', async () => {
  const { answer } = await run('N07 own web shop behind a busier stranger in the same /24');
  const view = find(answer, '198.51.100.0/24, unknown');
  expect(view.group.addressList).toHaveLength(9);
  expect(view.group.addressList.map((item) => item.ip)).toContain('198.51.100.40');
});

test('a pass that contradicts the signatures is named with the sender, and every doubt has a step', async () => {
  const { answer } = await run('N08 receiver writes raw pass for an unaligned service');
  expect(answer.doubts[0]?.text).toMatch(
    /a receiver says aligned while no signature or SPF result is for example\.com: invoice\.test$/,
  );
  for (const key of Object.keys(sets)) {
    const found = await run(key);
    for (const doubt of found.answer.doubts) {
      expect(doubt.action, `${key}: ${doubt.text}`).toMatch(/\.$/);
    }
  }
}, 180_000);

test('a report dated far ahead is refused by name', async () => {
  const files = sets['N14 one report dated a year ahead'] ?? [];
  const data = await ingest(
    files.map(([name, text]) => {
      const bytes = bytesOf(text);
      return { name, size: bytes.length, read: async () => bytes };
    }),
  );
  expect(data.files.find((file) => file.name === 'z.xml')).toMatchObject({
    status: 'failed',
    detail: 'the report is dated more than two days ahead, which no receiver does',
  });
});

test('mail with a failed own signature from one server for a day is asked about, with Not mine second', async () => {
  const { answer } = await run('N17 temporary failure of the own server on day 27');
  const view = answer.senders.find((item) => item.refused > 0);
  expect(view?.strong).toBe('the same address also sends mail that passes');
  expect(view?.open).toBe(true);
});

test('pct and sp are in the answer', async () => {
  const pct = await run('13 p=reject pct=10');
  expect(pct.answer.notes.join(' ')).toMatch(/p=reject is set for 10 % of mail only/);
  expect(pct.answer.title).toMatch(/^p=reject is already set\./);
  const sub = await run('12 subdomain fails, sp=none');
  expect(sub.answer.notes.join(' ')).toMatch(
    /sp=none: subdomains follow that and not p=quarantine/,
  );
  expect(find(sub.answer, 'shopsystem.test').text).toMatch(/In the From: shop\.example\.com/);
});

test('the strict sentence names the subdomain and the setting', async () => {
  const { answer } = await run('15 strict, From subdomain signed by main domain');
  expect(find(answer, 'example.com').text).toBe(
    'The names match your domain and receivers still counted it as not aligned. In the From: shop.example.com. Your record asks for an exact match (strict alignment).',
  );
});

test('the same set gives the same answer twice', async () => {
  const a = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  const b = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  expect(a.answer).toEqual(b.answer);
});

test('a sender with a strong sign of being the owner stays out of a bundle, and so do senders of more than fifty messages, and fewer than three networks are no bundle', async () => {
  const strong = await run('Q01 own server fails once between three forged networks');
  const bundleOf = (answer: Answer) => answer.senders.filter((view) => view.members.length > 0);
  expect(bundleOf(strong.answer)).toHaveLength(1);
  expect(bundleOf(strong.answer)[0]?.members).toHaveLength(3);
  expect(
    strong.answer.senders.find((view) => view.group.sender === '192.0.2.0/24, unknown'),
  ).toMatchObject({ kind: 'refused', members: [] });
  const large = await run(
    'Q02 one stranger network sends more than fifty messages between three small ones',
  );
  expect(bundleOf(large.answer)).toHaveLength(1);
  expect(bundleOf(large.answer)[0]?.members).toHaveLength(3);
  const two = await run('P04 own invoices 42 messages once, two small strangers');
  expect(bundleOf(two.answer)).toHaveLength(0);
  expect(
    two.answer.senders.find((view) => view.group.sender === '198.51.101.0/24, unknown')?.group
      .addresses,
  ).toBe(1);
});

test('small monthly invoices of the owner stand on their own between many forged networks', async () => {
  for (const key of [
    'P03 own invoices, 6 messages once, between 60 forged networks with 15 each',
    'P04 own invoices 42 messages once, two small strangers',
    'P11 ordinary company: shop unidentified, newsletter signs as itself, monthly invoices, 40 forged networks, a list, a forwarder',
    'P12 own shop from pay.example.com with 40 messages between four strangers',
  ]) {
    const { answer } = await run(key);
    const invoices = answer.senders.find((view) =>
      view.group.addressList.some((item) => item.ip.startsWith('198.51.101.')),
    );
    expect(invoices?.members, key).toEqual([]);
    expect(invoices?.open, key).toBe(true);
  }
});

test('a group holds every address it has, with the numbers', async () => {
  const { answer } = await run(
    'P09 one stranger network of 70 addresses in a /24 with the own shop as the smallest',
  );
  const view = find(answer, '198.51.100.0/24, unknown');
  expect(view.group.addresses).toBe(71);
  expect(view.group.addressList).toHaveLength(71);
  expect(view.group.addressList.map((item) => item.ip)).toContain('198.51.100.40');
  const bundle = await run(
    'P03 own invoices, 6 messages once, between 60 forged networks with 15 each',
  );
  const grouped = bundle.answer.senders.find((item) => item.members.length > 0);
  expect(grouped?.group.addressList).toHaveLength(grouped?.group.addresses ?? -1);
});

test('the small domain date is the earlier of the two rules', async () => {
  const { answer } = await run('P08 same, 90 days, two receivers', { days: 60 });
  const step = answer.steps[0];
  expect(step?.text).toMatch(/^Only \d+ messages of yours pass in/);
  expect(step?.action).toMatch(
    / (are reached|messages over 60 days are reached) in about \d+ more days, until about 20\d\d-\d\d-\d\d/,
  );
  const days = Number(/about (\d+) more days/.exec(step?.action ?? '')?.[1]);
  expect(days).toBeLessThan(20);
});

test('receivers that state fields differently are no change of policy, and one that really changes is', async () => {
  const same = await run('P06 receivers state fields differently, nothing changed');
  expect(same.facts.policyChanged).toBe(false);
  const changed = await run(
    '14 policy strict since last day, service signs with subdomain, sent until day 28',
  );
  expect(changed.facts.policyChanged).toBe(true);
});

test('mail that passed before the last failure is no proof of a repair', async () => {
  const { answer } = await run(
    'Q03 own service passed until day 20, fails from day 21 on, nothing passes after',
  );
  const view = find(answer, 'invoice.test');
  expect(view.proposed).toBe('');
  expect(view.passed).toBe(0);
});

test('when other mail of the sender passes, the page says so and does not claim proof', async () => {
  for (const key of [
    'R1 invoices from the own server fail on 1 December, only other mail of that server passes later',
    'R2 same address, payroll with From pay.example.com fails on 1 December, other From passes later',
    'R3 monthly campaign of the newsletter fails, its daily mail passes from another address',
    'R7 two programs behind one service, one repaired, the other has not sent since',
  ]) {
    const { answer } = await run(key);
    const view = answer.senders.find((item) => item.refused > 0 && item.group.addresses > 0);
    expect(view?.proof, key).toBe('mixed');
    expect(view?.proposed, key).toBe('');
    expect(view?.passed, key).toBe(0);
    expect(view?.mixed, key).toMatch(
      /^Other mail from here passes \([\d,]+ messages since 20\d\d-\d\d-\d\d\)\. These [\d,]+ messages did not: what were they\? Days: 20\d\d-\d\d-\d\d/,
    );
  }
  const r1 = await run(
    'R1 invoices from the own server fail on 1 December, only other mail of that server passes later',
  );
  expect(find(r1.answer, '192.0.2.0/24, unknown').mixed).toMatch(/Days: 2026-12-01\.$/);
});

test('only a sender of which everything failed before and everything passed after has proof', async () => {
  const fixed = await run('18 service failed until day 9, fixed after');
  expect(find(fixed.answer, 'invoice.test')).toMatchObject({
    proof: 'proven',
    proposed: '2026-12-08',
  });
  const never = await run(
    'P01 service "repaired" by the owner on 20 Dec, still failing yesterday, nothing passes since',
  );
  expect(find(never.answer, 'invoice.test').proof).toBe('unseen');
  const tested = await run(
    'R1 invoices from the own server fail on 1 December, only other mail of that server passes later',
    {
      choices: decided({ '192.0.2.0/24, unknown': 'tested' }, ['192.0.2.0/24, unknown']),
    },
  );
  expect(tested.answer.title).toBe(
    'Ready for p=reject, if the 1 sender you say you tested is repaired (your own statement)',
  );
  const notRepaired = await run(
    'R1 invoices from the own server fail on 1 December, only other mail of that server passes later',
    {
      choices: decided({ '192.0.2.0/24, unknown': 'todo' }),
    },
  );
  expect(notRepaired.answer.state).toBe('repair');
});

test('a sender that waits for proof is not counted as decided in the first line', async () => {
  const { answer } = await run(
    'P01 service "repaired" by the owner on 20 Dec, still failing yesterday, nothing passes since',
    {
      choices: decided({ 'invoice.test': 'repaired' }),
    },
  );
  expect(answer.line).not.toMatch(/decided about/);
});

test('strangers with one short burst each are one group of their own, with the biggest bursts first', async () => {
  const { answer } = await run('R6 sixty strangers that each send 9 messages on one day');
  const bundles = answer.senders.filter((view) => view.members.length > 0);
  expect(bundles).toHaveLength(1);
  expect(bundles[0]?.group.sender).toBe('60 networks with one short burst each');
  expect(answer.senders.length).toBeLessThan(5);
});

test('a network with a subdomain of the owner in From stays out of a group', async () => {
  const { answer } = await run(
    'Q04 own network with pay.example.com in From, many days with few messages, between three strangers',
  );
  const own = answer.senders.find((view) =>
    view.group.fromDomains.some((name) => name === 'pay.example.com'),
  );
  expect(own?.members).toEqual([]);
  expect(answer.senders.find((view) => view.members.length > 0)?.members).toHaveLength(3);
});

test('a field that a report leaves out says nothing when a change of policy is looked for', async () => {
  const { facts } = await run(
    'Q05 one receiver states the alignment in half of its reports and leaves it out in the others',
  );
  expect(facts.policyChanged).toBe(false);
});

test('a pass with another From domain at the same address is no proof', async () => {
  const { answer } = await run(
    'Q06 payroll from pay.example.com fails until day 14, the same address passes later with another From',
  );
  const view = find(answer, 'payroll.test');
  expect(view.proof).toBe('mixed');
  expect(view.proposed).toBe('');
});

test('proof is kept for each address and From domain together, however many From domains there are', async () => {
  const unknown = '198.51.100.0/24, unknown';
  const two = await run(
    'S1 own shop and payroll fail on one server, only the shop is repaired and seen again',
  );
  expect(find(two.answer, unknown)).toMatchObject({ proof: 'mixed', proposed: '', passed: 0 });
  expect(find(two.answer, unknown).mixed).toMatch(/^Other mail from here passes/);
  const all = await run('T1 three From domains fail at one address, all three are repaired');
  expect(find(all.answer, 'invoice.test')).toMatchObject({
    proof: 'proven',
    proposed: '2026-12-12',
  });
  const third = await run(
    'T2 three From domains fail at one address, two are repaired and the third is never seen again',
  );
  expect(find(third.answer, 'invoice.test')).toMatchObject({ proof: 'mixed', proposed: '' });
  const fourth = await run(
    'T3 four From domains fail at one address, the fourth is never seen passing',
  );
  expect(find(fourth.answer, 'invoice.test')).toMatchObject({ proof: 'mixed', proposed: '' });
  const clean = await run('S6 clean repair');
  expect(find(clean.answer, 'invoice.test')).toMatchObject({
    proof: 'proven',
    proposed: '2026-12-12',
  });
});

test('a small domain is told which rule its date comes from', async () => {
  const hundred = await run('17 small domain, 2 messages a day, 60 total');
  expect(hundred.answer.steps[0]?.action).toMatch(
    /at this rate 100 messages are reached in about \d+ more days/,
  );
  const sixty = await run('P08 same, 90 days, two receivers', { days: 60 });
  expect(sixty.answer.steps[0]?.action).toMatch(
    /at this rate 30 messages over 60 days are reached in about \d+ more days/,
  );
});
