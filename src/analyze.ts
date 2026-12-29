import type { Dataset, FileStatus, Line, ReportInfo } from './ingest.ts';

const day = 86400;
const gapAfter = 12 * 3600;
const tolerance = 3600;
const shown = { addresses: 20_000, lines: 100_000 };

type AddressInfo = {
  readonly ip: string;
  readonly count: number;
  readonly first: number;
  readonly last: number;
  readonly from: string;
  readonly signers: string;
};

export type Group = {
  readonly sender: string;
  readonly identity: 'dkim' | 'spf' | 'none';
  readonly messages: number;
  readonly aligned: number;
  readonly explained: number;
  readonly failing: number;
  readonly outside: number;
  readonly local: number;
  readonly odd: number;
  readonly days: number;
  readonly failingDays: number;
  readonly firstFailingDay: number;
  readonly lastFailingDay: number;
  readonly addresses: number;
  readonly addressList: readonly AddressInfo[];
  readonly lastFailingEnd: number;
  readonly passedFrom: number;
  readonly passedCount: number;
  readonly proof: 'proven' | 'mixed' | 'unseen';
  readonly otherCount: number;
  readonly otherSince: number;
  readonly failingDayList: readonly number[];
  readonly fromDomains: readonly string[];
  readonly signers: readonly string[];
  readonly envelopes: readonly string[];
  readonly receivers: number;
  readonly alignedEver: boolean;
  readonly ownFailed: boolean;
  readonly addressAligned: boolean;
  readonly inside: boolean;
};

type Receiver = {
  readonly org: string;
  readonly email: string;
  readonly reports: number;
  readonly messages: number;
  readonly covered: number;
  readonly reportDays: number;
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
  readonly window: number;
  readonly available: number;
  readonly droppedOld: number;
  readonly droppedMode: number;
  readonly mode: string;
  readonly reportDays: number;
  readonly conflicts: readonly string[];
  readonly oddMessages: number;
  readonly localMessages: number;
};

export type Result = {
  readonly days: number;
  readonly domains: readonly Facts[];
  readonly files: readonly FileStatus[];
  readonly failed: number;
  readonly duplicates: number;
  readonly skipped: number;
  readonly read: number;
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

const modeOf = (report: ReportInfo) => `${report.adkim || '?'}${report.aspf || '?'}`;

function compatible(one: string, other: string): boolean {
  return [0, 1].every((at) => one[at] === '?' || other[at] === '?' || one[at] === other[at]);
}

/** The alignment that most receivers state in their newest report. A field that is not stated says nothing. */
function referenceMode(reports: readonly ReportInfo[]): string {
  const newest = new Map<string, ReportInfo>();
  for (const report of reports) {
    const key = report.org.toLowerCase();
    const before = newest.get(key);
    if (modeOf(report) !== '??' && (before === undefined || report.end >= before.end)) {
      newest.set(key, report);
    }
  }
  const votes = new Map<string, number>();
  for (const report of newest.values()) {
    votes.set(modeOf(report), (votes.get(modeOf(report)) ?? 0) + 1);
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked.filter(([, count]) => count === ranked[0]?.[1]).map(([mode]) => mode);
  const latest = [...newest.values()]
    .sort((a, b) => b.end - a.end)
    .find((report) => top.includes(modeOf(report)));
  return latest === undefined ? '??' : modeOf(latest);
}

function inside(domain: string, other: string): boolean {
  return other === domain || other.endsWith(`.${domain}`);
}

function groups(lines: readonly Line[], domain: string, counted: (line: Line) => boolean): Group[] {
  type Tally = {
    sender: string;
    identity: 'dkim' | 'spf' | 'none';
    messages: number;
    aligned: number;
    explained: number;
    failing: number;
    outside: number;
    local: number;
    odd: number;
    days: Set<number>;
    failingDays: Set<number>;
    first: number;
    last: number;
    addresses: Map<
      string,
      {
        count: number;
        first: number;
        last: number;
        lastEnd: number;
        from: Set<string>;
        pairs: Map<string, number>;
        signers: Set<string>;
      }
    >;
    lastEnd: number;
    from: Set<string>;
    signers: Set<string>;
    envelopes: Set<string>;
    receivers: Set<string>;
    ownFailed: boolean;
    addressAligned: boolean;
  };
  const alignedAddresses = new Set<string>();
  const alignedBySender = new Map<string, Line[]>();
  const alignedByAddress = new Map<string, Line[]>();
  for (const line of lines) {
    if (line.aligned) {
      alignedAddresses.add(line.ip);
      const bySender = alignedBySender.get(line.sender) ?? [];
      bySender.push(line);
      alignedBySender.set(line.sender, bySender);
      const byAddress = alignedByAddress.get(line.ip) ?? [];
      byAddress.push(line);
      alignedByAddress.set(line.ip, byAddress);
    }
  }
  const by = new Map<string, Tally>();
  for (const line of lines) {
    const inFigure = counted(line);
    const refused = !line.aligned;
    if (!inFigure && !refused) {
      continue;
    }
    let tally = by.get(line.sender);
    if (tally === undefined) {
      tally = {
        sender: line.sender,
        identity: line.identity,
        messages: 0,
        aligned: 0,
        explained: 0,
        failing: 0,
        outside: 0,
        local: 0,
        odd: 0,
        days: new Set(),
        failingDays: new Set(),
        first: Number.POSITIVE_INFINITY,
        last: 0,
        addresses: new Map(),
        lastEnd: 0,
        from: new Set(),
        signers: new Set(),
        envelopes: new Set(),
        receivers: new Set(),
        ownFailed: false,
        addressAligned: false,
      };
      by.set(line.sender, tally);
    }
    if (inFigure) {
      tally.messages += line.count;
      tally.days.add(line.day);
      if (line.odd) {
        tally.odd += line.count;
      }
      if (line.aligned) {
        tally.aligned += line.count;
      } else if (line.explained) {
        tally.explained += line.count;
      } else {
        tally.failing += line.count;
      }
      if (refused && line.reasons.split(',').includes('local_policy')) {
        tally.local += line.count;
      }
    } else {
      tally.outside += line.count;
    }
    if (refused) {
      const info = tally.addresses.get(line.ip) ?? {
        count: 0,
        first: Number.POSITIVE_INFINITY,
        last: 0,
        lastEnd: 0,
        from: new Set<string>(),
        pairs: new Map<string, number>(),
        signers: new Set<string>(),
      };
      info.lastEnd = Math.max(info.lastEnd, line.end);
      info.pairs.set(line.headerFrom, Math.max(info.pairs.get(line.headerFrom) ?? 0, line.end));
      info.count += line.count;
      info.first = Math.min(info.first, line.day);
      info.last = Math.max(info.last, line.day);
      if (line.headerFrom !== '' && info.from.size < 3) {
        info.from.add(line.headerFrom);
      }
      for (const entry of line.dkimAuth.split('; ')) {
        const signer = entry.split(' ')[0] ?? '';
        if (signer !== '' && info.signers.size < 3) {
          info.signers.add(signer);
        }
      }
      tally.addresses.set(line.ip, info);
      tally.lastEnd = Math.max(tally.lastEnd, line.end);
      tally.failingDays.add(line.day);
      tally.first = Math.min(tally.first, line.day);
      tally.last = Math.max(tally.last, line.day);
      tally.ownFailed ||= line.ownFailed;
      tally.addressAligned ||= alignedAddresses.has(line.ip);
      tally.receivers.add(line.org.toLowerCase());
      for (const [set, value] of [
        [tally.from, line.headerFrom],
        [tally.envelopes, line.envelopeFrom],
      ] as const) {
        if (value !== '' && set.size < 3) {
          set.add(value);
        }
      }
      for (const entry of line.dkimAuth.split('; ')) {
        const name = entry.split(' ')[0] ?? '';
        if (name !== '' && tally.signers.size < 3) {
          tally.signers.add(name);
        }
      }
    }
  }
  const out = [...by.values()].map((tally) => {
    const list = [...tally.addresses.entries()].sort((a, b) => b[1].count - a[1].count);
    let proven = tally.addresses.size > 0;
    let firstPass = Number.POSITIVE_INFINITY;
    let passedCount = 0;
    const others = new Set<Line>(alignedBySender.get(tally.sender) ?? []);
    for (const [ip, info] of tally.addresses) {
      const lines = alignedByAddress.get(ip) ?? [];
      for (const line of lines) {
        others.add(line);
      }
      for (const [from, lastEnd] of info.pairs) {
        const before = lines.some((line) => line.day * day < lastEnd);
        const after = lines.filter((line) => line.day * day >= lastEnd && line.headerFrom === from);
        if (before || after.length === 0) {
          proven = false;
        } else {
          firstPass = after.reduce((least, line) => Math.min(least, line.day), firstPass);
          passedCount += after.reduce((sum, line) => sum + line.count, 0);
        }
      }
    }
    const otherList = [...others];
    return {
      sender: tally.sender,
      identity: tally.identity,
      messages: tally.messages,
      aligned: tally.aligned,
      explained: tally.explained,
      failing: tally.failing,
      outside: tally.outside,
      local: tally.local,
      odd: tally.odd,
      days: tally.days.size,
      failingDays: tally.failingDays.size,
      firstFailingDay: Number.isFinite(tally.first) ? tally.first : 0,
      lastFailingDay: tally.last,
      addresses: tally.addresses.size,
      addressList: list.map(([ip, info]) => ({
        ip,
        count: info.count,
        first: info.first,
        last: info.last,
        from: [...info.from].join(', '),
        signers: [...info.signers].join(', '),
      })),
      lastFailingEnd: tally.lastEnd,
      passedFrom: proven ? firstPass : 0,
      passedCount: proven ? passedCount : 0,
      proof: proven
        ? ('proven' as const)
        : otherList.length > 0
          ? ('mixed' as const)
          : ('unseen' as const),
      otherCount: otherList.reduce((sum, line) => sum + line.count, 0),
      otherSince: otherList.reduce(
        (least, line) => Math.min(least, line.day),
        Number.POSITIVE_INFINITY,
      ),
      failingDayList: [...tally.failingDays].sort((a, b) => a - b),
      fromDomains: [...tally.from],
      signers: [...tally.signers],
      envelopes: [...tally.envelopes],
      receivers: tally.receivers.size,
      alignedEver: tally.aligned > 0,
      ownFailed: tally.ownFailed,
      addressAligned: tally.addressAligned,
      inside:
        tally.identity !== 'none' && (inside(domain, tally.sender) || inside(tally.sender, domain)),
    };
  });
  return out.sort(
    (a, b) =>
      b.failing + b.explained + b.outside - (a.failing + a.explained + a.outside) ||
      b.messages - a.messages ||
      (a.sender < b.sender ? -1 : 1),
  );
}

/** A report of more than two days is named and counted for its mail, and does not count as time covered: one report could then decide. */
function daily(report: ReportInfo): boolean {
  return report.end - report.begin <= 2 * day + tolerance;
}

function receivers(reports: readonly ReportInfo[]): Receiver[] {
  const by = new Map<
    string,
    {
      org: string;
      email: string;
      reports: number;
      messages: number;
      spans: Gap[];
      days: Set<number>;
    }
  >();
  for (const report of reports) {
    const key = report.org.toLowerCase();
    const entry = by.get(key) ?? {
      org: report.org,
      email: report.email,
      reports: 0,
      messages: 0,
      spans: [],
      days: new Set<number>(),
    };
    entry.days.add(Math.floor((report.begin + report.end) / 2 / day));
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
      reportDays: entry.days.size,
    }))
    .sort((a, b) => b.messages - a.messages || (a.org < b.org ? -1 : 1));
}

/** A policy changed when one receiver states two different values for the same field. A field that is not stated says nothing. */
function changedPerReceiver(reports: readonly ReportInfo[]): boolean {
  const seen = new Map<string, Set<string>>();
  for (const report of reports) {
    for (const [field, value] of Object.entries({
      p: report.p,
      sp: report.sp,
      np: report.np,
      pct: report.pct,
      adkim: report.adkim,
      aspf: report.aspf,
      testing: report.testing,
    })) {
      if (value !== '') {
        const key = `${report.org.toLowerCase()}|${field}`;
        seen.set(key, (seen.get(key) ?? new Set<string>()).add(value));
      }
    }
  }
  return [...seen.values()].some((values) => values.size > 1);
}

function facts(
  domain: string,
  first: ReportInfo,
  reports: readonly ReportInfo[],
  lines: readonly Line[],
  every: readonly Line[],
  inFigure: (line: Line) => boolean,
  extra: Pick<
    Facts,
    'window' | 'available' | 'droppedOld' | 'droppedMode' | 'mode' | 'policyChanged'
  >,
  linesCap: number,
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
    adkim: extra.mode[0] === '?' ? '' : (extra.mode[0] ?? ''),
    aspf: extra.mode[1] === '?' ? '' : (extra.mode[1] ?? ''),
    testing: latest.testing,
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
    groups: groups(every, domain, inFigure),
    reportDays: new Set(reports.map((report) => Math.floor((report.begin + report.end) / 2 / day)))
      .size,
    dayRows: [...dayRows.values()].sort((a, b) => a.day - b.day),
    addressRows: addressRows.slice(0, shown.addresses),
    addressesTotal: addressRows.length,
    lines: sortedLines.slice(0, linesCap),
    linesTotal: sortedLines.length,
    emptyPeriods: reports.filter((report) => report.end === report.begin).length,
    longPeriods: reports.length - counted.length,
    ...extra,
    conflicts: reports.filter((report) => report.conflict !== '').map((report) => report.source),
    oddMessages: lines.filter((line) => line.odd).reduce((sum, line) => sum + line.count, 0),
    localMessages: lines
      .filter((line) => !line.aligned && line.reasons.split(',').includes('local_policy'))
      .reduce((sum, line) => sum + line.count, 0),
  };
}

/** Groups everything that was read by the domain of the policy, for the last `days` days of the reports of each domain (0 is all of them), and counts what became of every file. */
export function analyze(data: Dataset, days = 0, linesCap: number = shown.lines): Result {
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
  const middle = (report: ReportInfo) => Math.floor((report.begin + report.end) / 2 / day);
  const domains = [...reports.entries()]
    .flatMap(([domain, all]) => {
      const shortOnes = all.filter(daily);
      const newest = (shortOnes.length > 0 ? shortOnes : all).reduce(
        (most, report) => Math.max(most, report.end),
        0,
      );
      const oldest = (shortOnes.length > 0 ? shortOnes : all).reduce(
        (least, report) => Math.min(least, report.begin),
        newest,
      );
      const cutoff = days > 0 ? Math.floor(newest / day) - days + 1 : 0;
      const inWindow = all.filter((report) => middle(report) >= cutoff);
      const latest = inWindow.reduce<ReportInfo | undefined>(
        (best, report) => (best === undefined || report.end >= best.end ? report : best),
        undefined,
      );
      if (latest === undefined) {
        return [];
      }
      const mode = referenceMode(inWindow);
      const kept = inWindow.filter((report) => compatible(modeOf(report), mode));
      const first = kept[0] ?? latest;
      const counted = (line: Line) => line.day >= cutoff && compatible(line.mode, mode);
      const every = lines.get(domain) ?? [];
      return [
        facts(
          domain,
          first,
          kept,
          every.filter(counted),
          every,
          counted,
          {
            window: days,
            available: Math.max(1, Math.ceil((newest - oldest) / day)),
            droppedOld: all.length - inWindow.length,
            droppedMode: inWindow.length - kept.length,
            mode,
            policyChanged: changedPerReceiver(inWindow),
          },
          linesCap,
        ),
      ];
    })
    .sort((a, b) => b.messages - a.messages || (a.domain < b.domain ? -1 : 1));
  const count = (status: FileStatus['status']) =>
    data.files.filter((file) => file.status === status).length;
  return {
    days,
    domains,
    files: data.files,
    failed: count('failed'),
    duplicates: count('duplicate'),
    skipped: count('skipped'),
    read: count('read'),
  };
}

/** The result for the usual period, and for other periods that the reports are long enough for. */
export function analyzeViews(data: Dataset): Result[] {
  const longest = analyze(data, 0);
  const available = longest.domains.reduce((most, found) => Math.max(most, found.available), 0);
  const views = [30, 14, 60, 90]
    .filter((days) => days <= available || days === 30)
    .map((days) => analyze(data, days, 2000));
  return [...views.filter((view) => view.days !== 0), longest];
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

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en')} ${count === 1 ? one : many}`;
}

export function length(seconds: number): string {
  const days = seconds / day;
  return days < 1.5
    ? `${Math.max(0, Math.round(seconds / 3600))} hours`
    : `${days >= 10 ? Math.round(days) : Math.round(days * 10) / 10} days`;
}
