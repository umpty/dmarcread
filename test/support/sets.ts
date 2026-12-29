// The sets of the independent review of 2026-12-29 (dmarcread-1), as test data. Domains and addresses are invented.
type Pair = readonly [string, string];
type Auth = readonly [string, string, string?];
type SetRow = {
  readonly ip: string;
  readonly count: number;
  readonly dk: string;
  readonly sp: string;
  readonly dkim?: readonly Auth[];
  readonly spf?: readonly Auth[];
  readonly why?: string;
  readonly comment?: string;
  readonly from?: string;
  readonly env?: string;
};
type SetSpec = {
  readonly org: string;
  readonly id: string;
  readonly day?: number;
  readonly begin?: number;
  readonly end?: number;
  readonly dom?: string;
  readonly p?: string;
  readonly sp?: string;
  readonly pct?: number;
  readonly adkim?: string;
  readonly aspf?: string;
  readonly rows: readonly SetRow[];
  readonly v2?: boolean;
};
type MonthOptions = {
  readonly days?: number;
  readonly orgs?: readonly string[];
  readonly skip?: (day: number, org: string) => boolean;
  readonly base?: readonly SetRow[];
  readonly spec?: (day: number, org: string) => Partial<SetSpec>;
};
const D = 86400;
const T0 = Date.UTC(2026, 10, 28) / 1000; // 28 Nov, 30 days to 27 Dec
export const now = Date.UTC(2026, 11, 28, 12) / 1000;
const el = (n: string, v: string | number | undefined) =>
  v === undefined ? '' : `<${n}>${v}</${n}>`;
const row = (
  ip: string,
  count: number,
  dk: string,
  sp: string,
  o: Partial<SetRow> = {},
): SetRow => ({ ip, count, dk, sp, ...o });
function xml({
  org,
  id,
  day = 0,
  begin = T0 + day * D,
  end = begin + D - 1,
  dom = 'example.com',
  p = 'none',
  sp,
  pct = 100,
  adkim = 'r',
  aspf = 'r',
  rows,
  v2,
}: SetSpec): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<feedback${v2 ? ' xmlns="urn:ietf:params:xml:ns:dmarc-2.0"' : ''}>${el('version', '1.0')}<report_metadata>${el('org_name', org)}${el('email', `noreply@${org.replace(/[^a-z.]/gi, '')}`)}${el('report_id', id)}<date_range>${el('begin', begin)}${el('end', end)}</date_range></report_metadata><policy_published>${el('domain', dom)}${el('adkim', adkim)}${el('aspf', aspf)}${el('p', p)}${el('sp', sp)}${v2 ? '' : el('pct', pct)}</policy_published>` +
    rows
      .map(
        (r: SetRow) =>
          `<record><row>${el('source_ip', r.ip)}${el('count', r.count)}<policy_evaluated>${el('disposition', 'none')}${el('dkim', r.dk)}${el('spf', r.sp)}${r.why ? `<reason>${el('type', r.why)}${el('comment', r.comment)}</reason>` : ''}</policy_evaluated></row><identifiers>${el('header_from', r.from ?? dom)}${el('envelope_from', r.env ?? dom)}</identifiers><auth_results>${(r.dkim ?? []).map(([d, x, s]) => `<dkim>${el('domain', d)}${el('selector', s ?? 's1')}${el('result', x)}</dkim>`).join('')}${(r.spf ?? []).map(([d, x]) => `<spf>${el('domain', d)}${el('result', x)}</spf>`).join('')}</auth_results></record>`,
      )
      .join('\n') +
    '</feedback>\n'
  );
}
const own = (n = 20): SetRow =>
  row('192.0.2.10', n, 'pass', 'pass', {
    dkim: [['example.com', 'pass']],
    spf: [['example.com', 'pass']],
  });
const news = (n = 30): SetRow =>
  row('203.0.113.20', n, 'pass', 'fail', {
    dkim: [['example.com', 'pass', 'nl']],
    spf: [['bounce.newsletter.test', 'pass']],
  });
const none = (ip: string, n: number, o: Partial<SetRow> = {}): SetRow =>
  row(ip, n, 'fail', 'fail', { spf: [['example.com', 'fail']], ...o });
const orgs = ['receiver-a.test', 'receiver-b.test', 'receiver-c.test'] as const;
function month(
  extra: (day: number, org: string) => readonly SetRow[] = () => [],
  o: MonthOptions = {},
): Pair[] {
  const out: Pair[] = [];
  for (let d = 0; d < (o.days ?? 30); d++)
    for (const org of o.orgs ?? orgs) {
      if (o.skip?.(d, org)) continue;
      const rows = [...(o.base ?? [own(), news()]), ...extra(d, org)];
      if (!rows.length) continue;
      out.push([
        `${org}!example.com!${T0 + d * D}!${T0 + d * D + D - 1}.xml`,
        xml({ org, id: `${org}-${d}`, day: d, rows, ...(o.spec?.(d, org) ?? {}) }),
      ]);
    }
  return out;
}
export const sets: Readonly<Record<string, Pair[]>> = {
  '01 control, all aligned': month(),
  '02 invoicing program, own server without DKIM and SPF, once a month 40 invoices': month(
    (d, _o) => (d === 29 ? [none('198.51.100.40', 14)] : []),
  ),
  '03 same, every Monday': month((d) => (d % 7 === 2 ? [none('198.51.100.40', 60)] : [])),
  '04 own web shop, 10 addresses in one /24, every day, nothing passes': month((_d) =>
    Array.from({ length: 10 }, (_, i) => none(`198.51.100.${40 + i}`, 50)),
  ),
  '05 own server aligned, on 10 days its signature fails (same address)': month((d) =>
    d % 3 === 0 ? [none('192.0.2.10', 100, { dkim: [['example.com', 'fail']] })] : [],
  ),
  '06 invoicing broken key: own signature fails, once': month((d) =>
    d === 29 ? [none('198.51.100.40', 40, { dkim: [['example.com', 'fail', 'invoice']] })] : [],
  ),
  '07 failing service, receivers write local_policy on it': month((_d) => [
    row('198.51.100.40', 50, 'fail', 'fail', {
      dkim: [['invoice.test', 'pass']],
      why: 'local_policy',
      comment: 'p=none kept',
    }),
  ]),
  '08 identified service once a month': month((d) =>
    d === 29
      ? [
          row('198.51.100.40', 14, 'fail', 'fail', {
            dkim: [['invoice.test', 'pass']],
            spf: [['invoice.test', 'pass']],
          }),
        ]
      : [],
  ),
  '09 service SPF aligned only': month(() => [
    row('198.51.100.40', 14, 'fail', 'pass', {
      dkim: [['invoice.test', 'pass']],
      spf: [['bounce.example.com', 'pass']],
    }),
  ]),
  '10 mailing list, no reason given': month((d) =>
    d % 5
      ? []
      : [
          row('198.51.100.60', 2, 'fail', 'fail', {
            dkim: [['example.com', 'fail']],
            spf: [['lists.example.net', 'pass']],
            env: 'lists.example.net',
          }),
        ],
  ),
  '11 forwarder that keeps DKIM': month((_d) => [
    row('198.51.100.61', 2, 'pass', 'fail', {
      dkim: [['example.com', 'pass']],
      spf: [['forward.example.net', 'pass']],
    }),
  ]),
  '12 subdomain fails, sp=none': month(
    (_d) => [
      row('198.51.100.62', 5, 'fail', 'fail', {
        from: 'shop.example.com',
        dkim: [['shopsystem.test', 'pass']],
      }),
    ],
    { spec: () => ({ sp: 'none', p: 'quarantine' }) },
  ),
  '13 p=reject pct=10': month(undefined, { spec: () => ({ p: 'reject', pct: 10 }) }),
  '14 policy strict since last day, service signs with subdomain, sent until day 28': month(
    (d) =>
      d < 28
        ? [row('198.51.100.63', 20, 'pass', 'fail', { dkim: [['mail.example.com', 'pass']] })]
        : [],
    { spec: (d) => ({ adkim: d < 29 ? 'r' : 's' }) },
  ),
  '15 strict, From subdomain signed by main domain': month(
    () => [
      row('198.51.100.64', 5, 'fail', 'fail', {
        from: 'shop.example.com',
        dkim: [['example.com', 'pass']],
      }),
    ],
    { spec: () => ({ adkim: 's', aspf: 's' }) },
  ),
  '16 no mail in weekends (no reports then)': month(undefined, {
    skip: (d) => [0, 1].includes(d % 7),
  }),
  '17 small domain, 2 messages a day, 60 total': month(undefined, {
    base: [own(1)],
    orgs: orgs.slice(0, 2),
  }),
  '18 service failed until day 9, fixed after': [
    ...month((d) => [
      row('198.51.100.40', 50, d < 10 ? 'fail' : 'pass', 'fail', {
        dkim: [[d < 10 ? 'invoice.test' : 'example.com', 'pass']],
      }),
    ]),
  ],
  '19 one old report of a year ago in the folder': [
    ...month(),
    ['old.xml', xml({ org: orgs[0] ?? '', id: 'old', begin: T0 - 330 * D, rows: [own()] })],
  ],
  '20 receiver reuses its report id for a second part, that part has the failures': [
    ...month(),
    ...Array.from(
      { length: 30 },
      (_, d): Pair => [
        `${orgs[0]}!example.com!${T0 + d * D}!part2.xml`,
        xml({
          org: orgs[0],
          id: `${orgs[0]}-${d}`,
          day: d,
          rows: [row('198.51.100.40', 50, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })],
        }),
      ],
    ),
  ],
  '21 one receiver sees the failing sender without identification 12 of 30 days': month((d, o) =>
    o === orgs[1] && d % 5 < 2 ? [none('198.51.100.40', 200)] : [],
  ),
  '22 two domains, other one bad': [
    ...month(),
    ...month(undefined, {
      days: 30,
      spec: (d, o) => ({
        dom: 'example.org',
        id: `x${o}${d}`,
        rows: [row('198.51.100.40', 5, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })],
      }),
    }).map(([n, x]): Pair => [`org-${n}`, x]),
  ],
  '23 broken zip next to a good month': [...month(), ['holiday.zip', 'PK\x03\x04 broken']],
  '24 raw pass counted as aligned by receiver': month(() => [
    row('198.51.100.40', 50, 'pass', 'pass', {
      dkim: [['invoice.test', 'pass']],
      spf: [['invoice.test', 'pass']],
    }),
  ]),
  '25 only two days a month end missing: 14 days': month(undefined, {
    days: 14,
    spec: (d) => ({ begin: T0 + (d + 16) * D, end: T0 + (d + 17) * D - 1 }),
  }),
  '26 own server p=none, 3 days a week nothing passes, 45 % of all mail': month((d) =>
    [1, 3, 5].includes(d % 7) ? [none('198.51.100.40', 100)] : [],
  ),
  '27 forged earlier-named report with the id of the only report that shows the failure': [
    ...month((d, o) =>
      d === 29 && o === orgs[0]
        ? [row('198.51.100.40', 40, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })]
        : [],
    ),
    ['0.xml', xml({ org: orgs[0], id: `${orgs[0]}-29`, day: 29, rows: [own(20)] })],
  ],
  '28 cut off mail and mbox beside a good month': [
    ...month(),
    [
      'r.eml',
      'From: a@odd.test\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="q"\r\n\r\n--q\r\nContent-Type: text/plain\r\n\r\nThis is a report\r\n',
    ],
    ['Reports.mbox', 'From a@b Mon Dec 1 00:00:00 2026\r\nFrom: a@odd.test\r\n\r\nx'],
  ],
  '29 all reports invented by one stranger, two names, 14 days, real domain has 1 real day': month(
    undefined,
    {
      days: 14,
      orgs: orgs.slice(0, 2),
      spec: (d) => ({ begin: T0 + (d + 16) * D, end: T0 + (d + 17) * D - 1 }),
    },
  ),
  '40 small company': month((d, o) => [
    ...(d === 3 ? [none('198.51.100.40', 46, { env: 'invoices.example.com' })] : []),
    ...(o !== orgs[2]
      ? Array.from({ length: 6 }, (_, i) =>
          none(`203.0.113.${100 + ((d * 7 + i * 3) % 60)}`, 1 + (i % 3)),
        )
      : []),
    row('198.51.100.61', 2, 'pass', 'fail', {
      dkim: [['example.com', 'pass']],
      spf: [['forward.example.net', 'pass']],
    }),
  ]),
  '41 small company with list and service': month((d, _o) => [
    ...(d === 3 ? [none('198.51.100.40', 46)] : []),
    ...(d % 6 === 0
      ? [
          row('198.51.100.60', 2, 'fail', 'fail', {
            dkim: [['example.com', 'fail']],
            spf: [['lists.example.net', 'pass']],
          }),
        ]
      : []),
    row('198.51.100.70', 9, 'fail', 'fail', {
      dkim: [['invoice.test', 'pass']],
      spf: [['invoice.test', 'pass']],
    }),
    ...(d % 4 === 0
      ? [
          row('203.0.113.99', 3, 'fail', 'fail', {
            dkim: [['bulk.spam.test', 'pass']],
            spf: [['bulk.spam.test', 'pass']],
          }),
        ]
      : []),
  ]),
};
