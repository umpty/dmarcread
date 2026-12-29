import type { Dataset, FileStatus, Line, ReportInfo } from './ingest.ts';

const needs = { days: 14, messages: 100, receivers: 2, age: 14 };

const day = 86400;
const gapAfter = 12 * 3600;
const tolerance = 3600;
const shown = { addresses: 20_000, lines: 100_000 };

export type Group = {
  readonly sender: string;
  readonly identity: 'dkim' | 'spf' | 'none';
  readonly messages: number;
  readonly aligned: number;
  readonly explained: number;
  readonly failing: number;
  readonly days: number;
  readonly failingDays: number;
  readonly addresses: number;
  readonly addressMin: number;
  readonly addressMax: number;
  readonly hint: string;
  readonly alignedEver: boolean;
};

type Receiver = {
  readonly org: string;
  readonly email: string;
  readonly reports: number;
  readonly messages: number;
  readonly covered: number;
};

type DayRow = {
  readonly day: number;
  readonly reports: number;
  readonly messages: number;
  readonly aligned: number;
  readonly explained: number;
  readonly failing: number;
};

type AddressRow = {
  readonly ip: string;
  readonly messages: number;
  readonly aligned: number;
  readonly days: number;
  readonly senders: string;
};

type Gap = { readonly from: number; readonly to: number };

export type Facts = {
  readonly domain: string;
  readonly p: string;
  readonly sp: string;
  readonly np: string;
  readonly pct: string;
  readonly adkim: string;
  readonly aspf: string;
  readonly testing: string;
  readonly policyChanged: boolean;
  readonly begin: number;
  readonly end: number;
  readonly span: number;
  readonly covered: number;
  readonly gaps: readonly Gap[];
  readonly reports: readonly ReportInfo[];
  readonly receivers: readonly Receiver[];
  readonly messages: number;
  readonly aligned: number;
  readonly explained: number;
  readonly groups: readonly Group[];
  readonly dayRows: readonly DayRow[];
  readonly addressRows: readonly AddressRow[];
  readonly addressesTotal: number;
  readonly lines: readonly Line[];
  readonly linesTotal: number;
  readonly emptyPeriods: number;
  readonly longPeriods: number;
};

export type Result = {
  readonly domains: readonly Facts[];
  readonly files: readonly FileStatus[];
  readonly failed: number;
  readonly duplicates: number;
  readonly skipped: number;
  readonly read: number;
};

export type Answer = {
  readonly clear: boolean;
  readonly title: string;
  readonly covered: string;
  readonly reasons: readonly string[];
  readonly notes: readonly string[];
};

function merge(intervals: readonly Gap[], slack: number): Gap[] {
  const sorted = [...intervals].sort((a, b) => a.from - b.from);
  const out: Gap[] = [];
  for (const item of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && item.from <= last.to + slack) {
      out[out.length - 1] = { from: last.from, to: Math.max(last.to, item.to) };
    } else {
      out.push(item);
    }
  }
  return out;
}

function total(intervals: readonly Gap[]): number {
  return merge(intervals, 0).reduce((sum, item) => sum + (item.to - item.from), 0);
}

function spread(group: Pick<Group, 'addresses' | 'addressMax' | 'failing'>): boolean {
  return group.addresses >= 4 && group.addressMax * 2 < group.failing;
}

function inside(domain: string, other: string): boolean {
  return other === domain || other.endsWith(`.${domain}`);
}

function hint(
  group: Omit<Group, 'hint'>,
  facts: { domain: string; adkim: string; aspf: string },
  spanDays: number,
): string {
  if (group.failing === 0) {
    return group.explained > 0
      ? `${group.explained.toLocaleString('en')} failed with a reason the receiver names`
      : '';
  }
  if (group.identity === 'none') {
    const only = group.addresses === 1;
    if (only) {
      return `one address, nothing passes: is it yours? ${group.failingDays} of ${spanDays} days`;
    }
    return `${group.addresses} addresses, ${group.addressMin.toLocaleString('en')} to ${group.addressMax.toLocaleString('en')} each, nothing passes${spread(group) ? ': likely forged' : ': is one of them yours?'}`;
  }
  const how = group.identity === 'dkim' ? 'signs' : 'passes SPF';
  const strict = group.identity === 'dkim' ? facts.adkim === 's' : facts.aspf === 's';
  if (inside(facts.domain, group.sender) || inside(group.sender, facts.domain)) {
    return strict && group.sender !== facts.domain
      ? `${how} as ${group.sender}, and the policy asks for an exact match with ${facts.domain}`
      : `${how} as ${group.sender}, which belongs to ${facts.domain}, and the receivers still count it as not aligned`;
  }
  if (group.alignedEver) {
    return `some of its mail is aligned and some is not: look at what differs between the two`;
  }
  return group.identity === 'dkim'
    ? `signs as ${group.sender}: let it sign with ${facts.domain}`
    : `passes SPF as ${group.sender}, not as ${facts.domain}: let it sign with ${facts.domain}`;
}

function groups(
  lines: readonly Line[],
  facts: { domain: string; adkim: string; aspf: string },
  spanDays: number,
): Group[] {
  type Tally = {
    sender: string;
    identity: 'dkim' | 'spf' | 'none';
    messages: number;
    aligned: number;
    explained: number;
    failing: number;
    days: Set<number>;
    failingDays: Set<number>;
    addresses: Map<string, number>;
  };
  const by = new Map<string, Tally>();
  for (const line of lines) {
    let tally = by.get(line.sender);
    if (tally === undefined) {
      tally = {
        sender: line.sender,
        identity: line.identity,
        messages: 0,
        aligned: 0,
        explained: 0,
        failing: 0,
        days: new Set(),
        failingDays: new Set(),
        addresses: new Map(),
      };
      by.set(line.sender, tally);
    }
    tally.messages += line.count;
    tally.days.add(line.day);
    tally.addresses.set(line.ip, (tally.addresses.get(line.ip) ?? 0) + line.count);
    if (line.aligned) {
      tally.aligned += line.count;
    } else if (line.explained) {
      tally.explained += line.count;
    } else {
      tally.failing += line.count;
      tally.failingDays.add(line.day);
    }
  }
  const out = [...by.values()].map((tally) => {
    const counts = [...tally.addresses.values()];
    const base = {
      sender: tally.sender,
      identity: tally.identity,
      messages: tally.messages,
      aligned: tally.aligned,
      explained: tally.explained,
      failing: tally.failing,
      days: tally.days.size,
      failingDays: tally.failingDays.size,
      addresses: counts.length,
      addressMin: counts.reduce((least, value) => Math.min(least, value), Number.POSITIVE_INFINITY),
      addressMax: counts.reduce((most, value) => Math.max(most, value), 0),
      alignedEver: tally.aligned > 0,
    };
    return { ...base, hint: hint(base, facts, spanDays) };
  });
  return out.sort(
    (a, b) => b.failing - a.failing || b.messages - a.messages || (a.sender < b.sender ? -1 : 1),
  );
}

/** A report of more than two days is named and counted for its mail, and does not count as time covered: one report could then decide. */
function daily(report: ReportInfo): boolean {
  return report.end - report.begin <= 2 * day + tolerance;
}

function receivers(reports: readonly ReportInfo[]): Receiver[] {
  const by = new Map<
    string,
    { org: string; email: string; reports: number; messages: number; spans: Gap[] }
  >();
  for (const report of reports) {
    const key = report.org.toLowerCase();
    const entry = by.get(key) ?? {
      org: report.org,
      email: report.email,
      reports: 0,
      messages: 0,
      spans: [],
    };
    entry.reports += 1;
    entry.messages += report.messages;
    if (daily(report)) {
      entry.spans.push({ from: report.begin, to: report.end });
    }
    by.set(key, entry);
  }
  return [...by.values()]
    .map((entry) => ({
      org: entry.org,
      email: entry.email,
      reports: entry.reports,
      messages: entry.messages,
      covered: total(entry.spans),
    }))
    .sort((a, b) => b.messages - a.messages || (a.org < b.org ? -1 : 1));
}

function facts(
  domain: string,
  first: ReportInfo,
  reports: readonly ReportInfo[],
  lines: readonly Line[],
): Facts {
  const latest = reports.reduce((best, report) => (report.end >= best.end ? report : best), first);
  const counted = reports.filter(daily);
  const pool = counted.length > 0 ? counted : reports;
  const seed = pool[0] ?? first;
  const begin = pool.reduce((least, report) => Math.min(least, report.begin), seed.begin);
  const end = pool.reduce((most, report) => Math.max(most, report.end), seed.end);
  const spans = counted.map((report) => ({ from: report.begin, to: report.end }));
  const joined = merge(spans, gapAfter);
  const gaps = joined
    .slice(1)
    .map((item, index) => ({ from: joined[index]?.to ?? 0, to: item.from }));
  const span = counted.length > 0 ? end - begin : 0;
  const spanDays = Math.max(1, Math.round(span / day));
  const policyKey = (report: ReportInfo) =>
    [report.p, report.sp, report.np, report.pct, report.adkim, report.aspf, report.testing].join(
      '|',
    );
  const dayRows = new Map<number, DayRow>();
  const addresses = new Map<
    string,
    { messages: number; aligned: number; days: Set<number>; senders: Set<string> }
  >();
  let aligned = 0;
  let explained = 0;
  let messages = 0;
  for (const line of lines) {
    messages += line.count;
    const row = dayRows.get(line.day) ?? {
      day: line.day,
      reports: 0,
      messages: 0,
      aligned: 0,
      explained: 0,
      failing: 0,
    };
    const next = {
      ...row,
      messages: row.messages + line.count,
      aligned: row.aligned + (line.aligned ? line.count : 0),
      explained: row.explained + (!line.aligned && line.explained ? line.count : 0),
      failing: row.failing + (!line.aligned && !line.explained ? line.count : 0),
    };
    dayRows.set(line.day, next);
    if (line.aligned) {
      aligned += line.count;
    } else if (line.explained) {
      explained += line.count;
    }
    const address = addresses.get(line.ip) ?? {
      messages: 0,
      aligned: 0,
      days: new Set<number>(),
      senders: new Set<string>(),
    };
    address.messages += line.count;
    address.aligned += line.aligned ? line.count : 0;
    address.days.add(line.day);
    if (address.senders.size < 4) {
      address.senders.add(line.sender);
    }
    addresses.set(line.ip, address);
  }
  for (const report of reports) {
    const index = Math.floor((report.begin + report.end) / 2 / day);
    const row = dayRows.get(index);
    if (row !== undefined) {
      dayRows.set(index, { ...row, reports: row.reports + 1 });
    } else {
      dayRows.set(index, {
        day: index,
        reports: 1,
        messages: 0,
        aligned: 0,
        explained: 0,
        failing: 0,
      });
    }
  }
  const addressRows = [...addresses.entries()]
    .map(([ip, entry]) => ({
      ip,
      messages: entry.messages,
      aligned: entry.aligned,
      days: entry.days.size,
      senders: [...entry.senders].join(', '),
    }))
    .sort((a, b) => b.messages - a.messages || (a.ip < b.ip ? -1 : 1));
  const sortedLines = [...lines].sort((a, b) => b.count - a.count);
  return {
    domain,
    p: latest.p,
    sp: latest.sp,
    np: latest.np,
    pct: latest.pct,
    adkim: latest.adkim,
    aspf: latest.aspf,
    testing: latest.testing,
    policyChanged: new Set(reports.map(policyKey)).size > 1,
    begin,
    end,
    span,
    covered: total(spans),
    gaps,
    reports,
    receivers: receivers(reports),
    messages,
    aligned,
    explained,
    groups: groups(lines, { domain, adkim: latest.adkim, aspf: latest.aspf }, spanDays),
    dayRows: [...dayRows.values()].sort((a, b) => a.day - b.day),
    addressRows: addressRows.slice(0, shown.addresses),
    addressesTotal: addressRows.length,
    lines: sortedLines.slice(0, shown.lines),
    linesTotal: sortedLines.length,
    emptyPeriods: reports.filter((report) => report.end === report.begin).length,
    longPeriods: reports.length - counted.length,
  };
}

/** Groups everything that was read by the domain of the policy, and counts what became of every file. */
export function analyze(data: Dataset): Result {
  const reports = new Map<string, ReportInfo[]>();
  for (const report of data.reports) {
    const list = reports.get(report.domain) ?? [];
    list.push(report);
    reports.set(report.domain, list);
  }
  const lines = new Map<string, Line[]>();
  for (const line of data.records.values()) {
    const list = lines.get(line.domain) ?? [];
    list.push(line);
    lines.set(line.domain, list);
  }
  const domains = [...reports.entries()]
    .flatMap(([domain, list]) =>
      list[0] === undefined ? [] : [facts(domain, list[0], list, lines.get(domain) ?? [])],
    )
    .sort((a, b) => b.messages - a.messages || (a.domain < b.domain ? -1 : 1));
  const count = (status: FileStatus['status']) =>
    data.files.filter((file) => file.status === status).length;
  return {
    domains,
    files: data.files,
    failed: count('failed'),
    duplicates: count('duplicate'),
    skipped: count('skipped'),
    read: count('read'),
  };
}

const date = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const dayMonth = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
});

export function period(begin: number, end: number): string {
  const from = new Date(begin * 1000);
  const to = new Date(Math.max(begin, end - 1) * 1000);
  const same = from.getUTCFullYear() === to.getUTCFullYear();
  if (same && from.getUTCMonth() === to.getUTCMonth() && from.getUTCDate() === to.getUTCDate()) {
    return date.format(from);
  }
  if (same && from.getUTCMonth() === to.getUTCMonth()) {
    return `${from.getUTCDate()} to ${date.format(to)}`;
  }
  return same
    ? `${dayMonth.format(from)} to ${date.format(to)}`
    : `${date.format(from)} to ${date.format(to)}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en')} ${count === 1 ? one : many}`;
}

function length(seconds: number): string {
  const days = seconds / day;
  return days < 1.5
    ? `${Math.max(0, Math.round(seconds / 3600))} hours`
    : `${days >= 10 ? Math.round(days) : Math.round(days * 10) / 10} days`;
}

export function blocking(facts: Facts, ignored: ReadonlySet<string>): Group[] {
  const spanDays = Math.max(1, Math.round(facts.span / day));
  return facts.groups.filter((group) => {
    if (group.failing === 0 || ignored.has(group.sender)) {
      return false;
    }
    return (
      group.identity !== 'none' ||
      group.alignedEver ||
      (group.failingDays * 2 > spanDays && !spread(group))
    );
  });
}

/** The answer for one domain, from what the reports show. `now` is in seconds, and `unread` is the number of report files that could not be read. */
export function decide(
  facts: Facts,
  now: number,
  unread: number,
  ignored: ReadonlySet<string> = new Set(),
): Answer {
  const reasons: string[] = [];
  const notes: string[] = [];
  const stopping = blocking(facts, ignored);
  const covered = `${period(facts.begin, facts.end)}, ${plural(facts.reports.length, 'report')} from ${plural(facts.receivers.length, 'receiver')}, ${plural(facts.messages, 'message')}`;
  if (facts.span + tolerance < needs.days * day) {
    reasons.push(`The reports cover ${length(facts.span)} and ${needs.days} days are needed`);
  }
  if (facts.gaps.length > 0) {
    const biggest = [...facts.gaps].sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    reasons.push(
      `${plural(facts.gaps.length, 'gap')} without any report${biggest === undefined ? '' : `, the longest ${length(biggest.to - biggest.from)} after ${period(biggest.from - 1, biggest.from)}`}`,
    );
  }
  if (facts.messages < needs.messages) {
    reasons.push(
      `Only ${plural(facts.messages, 'message')} are in the reports and ${needs.messages} are needed`,
    );
  }
  const regular = facts.receivers.filter((receiver) => receiver.covered * 2 >= facts.span).length;
  if (regular < needs.receivers) {
    reasons.push(
      `${plural(regular, 'receiver')} reported for at least half of the period and ${needs.receivers} are needed`,
    );
  }
  if (unread > 0) {
    reasons.push(`${plural(unread, 'file')} that should hold reports could not be read`);
  }
  if (now - facts.end > needs.age * day) {
    reasons.push(`The newest report ends ${Math.floor((now - facts.end) / day)} days ago`);
  }
  if (stopping.length > 0) {
    reasons.push(
      `${plural(stopping.length, 'sender')} ${stopping.length === 1 ? 'fails' : 'fail'}: ${stopping
        .slice(0, 5)
        .map((group) => group.sender)
        .join(', ')}${stopping.length > 5 ? ' and more' : ''}`,
    );
  }
  const left = facts.groups.filter(
    (group) => group.failing > 0 && !stopping.includes(group) && !ignored.has(group.sender),
  );
  if (left.length > 0) {
    notes.push(
      `Failing and not counted, because nothing passes, and the mail is spread over many addresses or seen on few days: ${plural(left.length, 'sender')}, ${plural(
        left.reduce((sum, group) => sum + group.failing, 0),
        'message',
      )}. If one of them is yours it has to be fixed first`,
    );
  }
  if (ignored.size > 0) {
    notes.push(`Left out because you said they are not yours: ${[...ignored].join(', ')}`);
  }
  if (facts.explained > 0) {
    notes.push(
      `${plural(facts.explained, 'message')} failed with a reason that receivers name, such as a mailing list or a forwarder`,
    );
  }
  notes.push(
    'Not in these reports: receivers that send none, and mail that is sent less often than the period covers',
  );
  notes.push('A report is what a receiver says. Anybody can send one');
  if (facts.policyChanged) {
    notes.push('The policy changed during the period, the newest is shown');
  }
  if (facts.longPeriods > 0) {
    notes.push(
      `${plural(facts.longPeriods, 'report')} ${facts.longPeriods === 1 ? 'covers' : 'cover'} more than two days, so they do not count as time covered, and the days in the table are rough`,
    );
  }
  if (facts.emptyPeriods > 0) {
    notes.push(
      `${plural(facts.emptyPeriods, 'report')} ${facts.emptyPeriods === 1 ? 'states' : 'state'} a period of no length, and add nothing to the time covered`,
    );
  }
  if (facts.testing === 'y') {
    notes.push('The record is in testing mode (t=y)');
  }
  const refusedGroups = facts.groups.filter((group) => group.failing > 0);
  const refused = refusedGroups.reduce((sum, group) => sum + group.failing, 0);
  notes.unshift(
    refusedGroups.length === 0
      ? 'No sender with refused mail in these reports. This is not a yes: see below what the reports cannot show'
      : `Would be refused: ${refusedGroups
          .slice(0, 8)
          .map((group) => `${group.sender} (${group.failing.toLocaleString('en')})`)
          .join(
            ', ',
          )}${refusedGroups.length > 8 ? ' and more' : ''}. Only you know which of these are yours`,
  );
  const clear = reasons.length === 0;
  const title = `${facts.p === 'reject' ? 'p=reject is already set. ' : ''}${plural(refused, 'message')} of ${facts.messages.toLocaleString('en')} in these reports would be refused`;
  return { clear, title, covered, reasons, notes };
}
