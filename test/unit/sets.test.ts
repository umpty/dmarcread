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
  entries: Record<string, 'mine' | 'notMine'>,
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

test('point 1: own mail that nothing identifies is never passed over, whatever its pattern', async () => {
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

test('point 1: the first line counts the refused mail, and says it also for the failing server that has passing mail', async () => {
  const shop = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  expect(shop.answer.line).toBe('45,000 of 49,500 messages in these reports would be refused');
  const mixed = await run('05 own server aligned, on 10 days its signature fails (same address)');
  expect(mixed.answer.line).toBe('3,000 of 7,500 messages in these reports would be refused');
  const unknown = mixed.answer.senders.find(
    (view) => view.group.identity === 'none' && view.refused > 0,
  );
  expect(unknown?.strong).toBe('the same address also sends mail that passes');
});

test('point 1: a failed signature of the own domain marks the sender as probably yours', async () => {
  const { answer } = await run('06 invoicing broken key: own signature fails, once');
  const view = answer.senders.find((item) => item.refused > 0);
  expect(view?.strong).toBe('a signature with your domain is on it and failed');
});

test('point 1: nothing says likely forged, and nothing tells to sign without saying whose it is', async () => {
  for (const key of Object.keys(sets)) {
    const { answer } = await run(key);
    const all = JSON.stringify(answer);
    expect(all, key).not.toMatch(/likely forged/);
    for (const view of answer.senders) {
      expect(`${view.text} ${view.action}`, key).not.toMatch(/^let it sign/);
    }
  }
}, 120_000);

test('point 2: not mine for a sender under the own domain needs a second answer, and the yes names the ticks', async () => {
  const key = '15 strict, From subdomain signed by main domain';
  const first = await run(key, { choices: decided({ 'example.com': 'notMine' }) });
  expect(first.answer.state).toBe('decide');
  const sure = await run(key, { choices: decided({ 'example.com': 'notMine' }, ['example.com']) });
  expect(sure.answer.state).toBe('ready');
  expect(sure.answer.title).toMatch(/^Ready for p=reject, if the 1 sender you ticked is not yours/);
  expect(sure.answer.line).toMatch(/of them from senders you ticked as not yours/);
});

test('point 2: four ticks are all named in the answer line', async () => {
  const key = '41 small company with list and service';
  const entries: Record<string, 'notMine'> = {};
  const { answer } = await run(key);
  for (const view of answer.senders.filter((item) => item.kind === 'refused')) {
    entries[view.group.sender] = 'notMine';
  }
  const sure = answer.senders.filter((item) => item.strong !== '').map((item) => item.group.sender);
  const done = await run(key, { choices: decided(entries, sure) });
  expect(done.answer.title).toMatch(
    /^Ready for p=reject, if the \d senders you ticked are not yours/,
  );
  expect(done.answer.ticked).toBe(done.answer.refused);
});

test('point 2: a decision of "mine" asks for repair and is never a yes', async () => {
  const { answer } = await run(
    '04 own web shop, 10 addresses in one /24, every day, nothing passes',
    {
      choices: decided({ '198.51.100.0/24, unknown': 'mine' }),
    },
  );
  expect(answer.state).toBe('repair');
});

test('point 2: the list of mail that is sent rarely has to be ticked before a yes', async () => {
  const clean = await run('01 control, all aligned', { choices: decided({}, [], false) });
  expect(clean.answer.state).toBe('rare');
  const ticked = await run('01 control, all aligned', { choices: decided({}) });
  expect(ticked.answer.state).toBe('ready');
  expect(ticked.answer.title).toBe('Ready for p=reject, as far as these reports show');
  expect(ticked.answer.covered).toMatch(/^The reports run from 28 November to 27 December 2026/);
});

test('point 3: a second report with the same id and other contents counts as a report of its own, and is named', async () => {
  const { facts, answer } = await run(
    '20 receiver reuses its report id for a second part, that part has the failures',
  );
  expect(facts.conflicts.length).toBe(30);
  expect(answer.state).toBe('decide');
  expect(answer.doubts.join(' ')).toMatch(
    /share an id with another report and hold other contents/,
  );
  const forged = await run(
    '27 forged earlier-named report with the id of the only report that shows the failure',
  );
  expect(forged.facts.conflicts).toHaveLength(1);
  expect(forged.answer.line).toMatch(/^40 of 4,560 messages/);
  expect(forged.answer.state).toBe('decide');
});

test('point 4: a local policy of a receiver is failing mail and the sender is asked about', async () => {
  const { answer } = await run('07 failing service, receivers write local_policy on it');
  expect(answer.line).toBe('4,500 of 9,000 messages in these reports would be refused');
  expect(find(answer, 'invoice.test').open).toBe(true);
  expect(answer.doubts.join(' ')).toMatch(/local policy for 4,500 messages/);
});

test('point 5: when alignment became stricter only the reports under the present setting count', async () => {
  const { facts, answer } = await run(
    '14 policy strict since last day, service signs with subdomain, sent until day 28',
  );
  expect(facts.droppedMode).toBe(87);
  expect(answer.state).toBe('evidence');
  expect(answer.line).toBe('0 of 150 messages in these reports would be refused');
  expect(answer.doubts.join(' ')).toMatch(
    /Alignment changed on 2026-12-27: 87 reports under the old setting are left out/,
  );
  expect(answer.steps[0]?.action).toMatch(
    /^Alignment changed on 2026-12-27: save the reports until 14 days have passed since then/,
  );
});

test('point 6: days without mail do not make a gap, and a small domain is told what to do', async () => {
  const weekends = await run('16 no mail in weekends (no reports then)');
  expect(weekends.answer.steps.map((step) => step.text).join(' ')).not.toMatch(/gap/);
  const small = await run('17 small domain, 2 messages a day, 60 total');
  const step = small.answer.steps.find((item) => /Only 60 messages/.test(item.text));
  expect(step?.action).toMatch(
    /send yourself a mail from each program you use, and start with p=quarantine/,
  );
});

test('point 6: a sender that was repaired does not stop the answer, and says since when', async () => {
  const { answer } = await run('18 service failed until day 9, fixed after');
  const view = find(answer, 'invoice.test');
  expect(view.kind).toBe('repaired');
  expect(view.text).toMatch(/^Last failed on 2026-12-0\d, \d+ days clean since\.$/);
  expect(answer.senders.some((item) => item.open)).toBe(false);
});

test('point 6: one old file does not block when the period is the last 30 days, and the longer period says what to do', async () => {
  const month = await run('19 one old report of a year ago in the folder');
  expect(month.answer.state).toBe('rare');
  const all = await run('19 one old report of a year ago in the folder', { days: 0 });
  expect(all.answer.state).toBe('evidence');
  expect(all.answer.steps.every((step) => step.action !== '')).toBe(true);
  expect(all.answer.steps.map((step) => step.action).join(' ')).toMatch(
    /choose a period that starts after the gap/,
  );
});

test('point 6: a file that cannot be read is named in the step, with what to do', async () => {
  const { answer } = await run('23 broken zip next to a good month');
  expect(answer.state).toBe('evidence');
  expect(answer.steps[0]?.text).toMatch(/could not be read: holiday\.zip/);
  expect(answer.steps[0]?.action).toMatch(/Open the list of files/);
});

test('point 6: every reason that stops the answer ends in a step that can be done', async () => {
  for (const key of Object.keys(sets)) {
    for (const days of [0, 30]) {
      const { answer } = await run(key, { days });
      for (const step of answer.steps) {
        expect(step.action, `${key} ${step.text}`).toMatch(/\.$/);
      }
    }
  }
}, 120_000);

test('point 7: a mailing list is not told to sign, and a stranger is told that refusing suits', async () => {
  const list = await run('10 mailing list, no reason given');
  const view = list.answer.senders.find((item) => item.group.sender === 'lists.example.net');
  expect(view?.text).toBe(
    'Probably a mailing list or forwarder: your own signature is on the mail and failed, and SPF passes for lists.example.net.',
  );
  expect(view?.action).toMatch(/you cannot repair it/);
  const bulk = await run('41 small company with list and service');
  expect(find(bulk.answer, 'bulk.spam.test').action).toMatch(
    /If it is somebody else, refusing is what you want\.$/,
  );
});

test('point 7: the sentence about strict alignment names the subdomain and the setting', async () => {
  const { answer } = await run('15 strict, From subdomain signed by main domain');
  const view = find(answer, 'example.com');
  expect(view.text).toBe(
    'The names match your domain and receivers still counted it as not aligned. In the From: shop.example.com. Your record asks for an exact match (strict alignment).',
  );
});

test('point 8: pct and sp are in the answer', async () => {
  const pct = await run('13 p=reject pct=10');
  expect(pct.answer.notes.join(' ')).toMatch(/p=reject is set for 10 % of mail only/);
  expect(pct.answer.title).toMatch(/^p=reject is already set\./);
  const sub = await run('12 subdomain fails, sp=none');
  expect(sub.answer.notes.join(' ')).toMatch(
    /sp=none: subdomains follow that and not p=quarantine/,
  );
  expect(find(sub.answer, 'shopsystem.test').text).toMatch(/In the From: shop\.example\.com/);
});

test('the same set at an hour of the clock gives the same answer', async () => {
  const a = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  const b = await run('04 own web shop, 10 addresses in one /24, every day, nothing passes');
  expect(a.answer).toEqual(b.answer);
});
