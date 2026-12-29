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
  readonly adkim?: string | null;
  readonly aspf?: string | null;
  readonly rows: readonly SetRow[];
  readonly v2?: boolean;
};
type MonthOptions = {
  readonly days?: number;
  readonly from?: number;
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
    `<?xml version="1.0" encoding="UTF-8"?>\n<feedback${v2 ? ' xmlns="urn:ietf:params:xml:ns:dmarc-2.0"' : ''}>${el('version', '1.0')}<report_metadata>${el('org_name', org)}${el('email', `noreply@${org.replace(/[^a-z.]/gi, '')}`)}${el('report_id', id)}<date_range>${el('begin', begin)}${el('end', end)}</date_range></report_metadata><policy_published>${el('domain', dom)}${el('adkim', adkim ?? undefined)}${el('aspf', aspf ?? undefined)}${el('p', p)}${el('sp', sp)}${v2 ? '' : el('pct', pct)}</policy_published>` +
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
  for (let d = o.from ?? 0; d < (o.days ?? 30); d++)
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
const dual = (n: number): SetRow =>
  row('203.0.113.20', n, 'pass', 'fail', {
    dkim: [
      ['newsletter.test', 'pass'],
      ['example.com', 'pass'],
    ],
    spf: [['newsletter.test', 'pass']],
  });
const net = (i: number) => `100.${64 + (i % 60)}.${(i * 7) % 250}.${((i * 13) % 250) + 1}`;
const forged = (n: number) => Array.from({ length: n }, (_, i) => i);
const second: Record<string, Pair[]> = {
  'N01 invoices from the own server address fail on day 3, other mail of that server passes daily':
    month((d) => (d === 3 ? [none('192.0.2.10', 40)] : [])),
  'N02 newsletter service passes daily, its monthly campaign fails on day 5': month(
    (d) =>
      d === 5
        ? [
            row('203.0.113.21', 900, 'fail', 'fail', {
              dkim: [['newsletter.test', 'pass']],
              spf: [['newsletter.test', 'pass']],
            }),
          ]
        : [],
    { base: [own(), dual(30)] },
  ),
  'N03 invoices on 27 October and 27 November fail, window is 28 Nov to 27 Dec': month(
    (d) =>
      d === -32 || d === -1
        ? [row('198.51.100.40', 80, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })]
        : [],
    { from: -40 },
  ),
  'N04 strict record, two receivers leave adkim and aspf out, only the third sees the failing service':
    month(
      (_d, o) =>
        o === orgs[0]
          ? [row('198.51.100.40', 25, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })]
          : [],
      {
        spec: (_d, o) => (o === orgs[0] ? { adkim: 's', aspf: 's' } : { adkim: null, aspf: null }),
      },
    ),
  'N05 own newsletter with a broken key: own signature fails, SPF passes for the service': month(
    () => [
      row('203.0.113.20', 30, 'fail', 'fail', {
        dkim: [['example.com', 'fail', 'nl']],
        spf: [['bounce.newsletter.test', 'pass']],
      }),
    ],
    { base: [own()] },
  ),
  'N06 no own mail in the reports at all, only forged': month(
    () => forged(3).map((i) => none(net(i), 2)),
    { base: [] },
  ),
  'N07 own web shop behind a busier stranger in the same /24': month((d) => [
    ...forged(8).map((i) => none(`198.51.100.${100 + i}`, 5)),
    ...(d === 9 ? [none('198.51.100.40', 6)] : []),
  ]),
  'N08 receiver writes raw pass for an unaligned service': month(() => [
    row('198.51.100.40', 50, 'pass', 'pass', {
      dkim: [['invoice.test', 'pass']],
      spf: [['invoice.test', 'pass']],
    }),
  ]),
  'N09 weekday mail only, 30 days': month(undefined, {
    skip: (d) => [5, 6].includes((d + 3) % 7),
  }),
  'N10 weekday mail only, 60 days': month(undefined, {
    from: -30,
    skip: (d) => [5, 6].includes((d + 703) % 7),
  }),
  'N11 closed for ten days over a holiday': month(undefined, {
    from: -30,
    skip: (d) => d > 5 && d < 16,
  }),
  'N12 very small: one mail every fifth day to two receivers, 90 days, all pass': month(undefined, {
    from: -60,
    base: [own(1)],
    orgs: orgs.slice(0, 2),
    skip: (d) => (d + 600) % 5 !== 0,
  }),
  'N13 ordinary company forged from 60 networks': month((d) =>
    forged(60)
      .filter((i) => (i + d) % 6 === 0)
      .map((i) => none(net(i), 1)),
  ),
  'N14 one report dated a year ahead': [
    ...month(),
    ['z.xml', xml({ org: 'x.test', id: 'f', begin: T0 + 400 * D, rows: [own(1)] })],
  ],
  'N15 one report of a stranger with strict alignment, newest of all': [
    ...month(),
    [
      'z.xml',
      xml({
        org: 'x.test',
        id: 'f',
        begin: T0 + 29 * D + 3600,
        adkim: 's',
        aspf: 's',
        rows: [own(1)],
      }),
    ],
  ],
  'N16 own service repaired 16 days ago, sends from a pool, one address not seen again': month(
    (d) => [
      row(
        `198.51.100.${40 + (d % 9 === 4 && d < 14 ? 9 : d % 3)}`,
        10,
        d < 14 ? 'fail' : 'pass',
        'fail',
        {
          dkim: [[d < 14 ? 'invoice.test' : 'example.com', 'pass']],
        },
      ),
    ],
  ),
  'N17 temporary failure of the own server on day 27': month((d) =>
    d === 27 ? [none('192.0.2.10', 4, { dkim: [['example.com', 'temperror']] })] : [],
  ),
  'N18 quarterly statement, repaired group by a different stream of a subdomain': month((d) =>
    d === 2
      ? [
          row('198.51.100.90', 200, 'fail', 'fail', {
            from: 'pay.example.com',
            dkim: [['payroll.test', 'pass']],
          }),
        ]
      : d % 2
        ? [
            row('198.51.100.90', 2, 'pass', 'fail', {
              dkim: [
                ['payroll.test', 'pass'],
                ['example.com', 'pass'],
              ],
            }),
          ]
        : [],
  ),
};
const pool = (f: (ip: string) => SetRow): SetRow[] =>
  [0, 1, 2, 3].map((i) => f(`203.0.113.${20 + i}`));
const shop = (): SetRow => none('198.51.100.40', 15);
const inv = (d: number): SetRow[] => (d === 3 ? [none('198.51.101.7', 14)] : []);
const forg = (d: number, n = 40): SetRow[] =>
  forged(n)
    .filter((i) => (i + d) % 6 === 0)
    .map((i) => none(net(i), 1));
const third: Record<string, Pair[]> = {
  'P01 service "repaired" by the owner on 20 Dec, still failing yesterday, nothing passes since':
    month(() => [row('198.51.100.40', 20, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })]),
  'P02 own newsletter, broken key, service sends from four addresses': month(
    () =>
      pool((ip) =>
        row(ip, 8, 'fail', 'fail', {
          dkim: [['example.com', 'fail', 'nl']],
          spf: [['bounce.newsletter.test', 'pass']],
        }),
      ),
    { base: [own()] },
  ),
  'P03 own invoices, 6 messages once, between 60 forged networks with 15 each': month((d) => [
    ...forg(d, 60),
    ...(d === 3 ? [none('198.51.101.7', 2)] : []),
  ]),
  'P04 own invoices 42 messages once, two small strangers': month((d) => [
    ...(d === 3 ? [none('198.51.101.7', 14)] : []),
    ...(d % 9 === 0 ? forged(2).map((i) => none(net(i), 1)) : []),
  ]),
  'P05 strict since day 10, monthly payroll passed relaxed on day 3': month(
    (d) =>
      d === 3
        ? [row('198.51.100.90', 60, 'pass', 'fail', { dkim: [['mail.example.com', 'pass']] })]
        : [],
    { spec: (d) => (d < 10 ? {} : { adkim: 's', aspf: 's' }) },
  ),
  'P06 receivers state fields differently, nothing changed': month(undefined, {
    spec: (_d, o) => (o === orgs[0] ? {} : { adkim: null, aspf: null }),
  }),
  'P07 one mail every other day, 30 days': month(undefined, {
    base: [own(1)],
    orgs: orgs.slice(0, 1),
    skip: (d) => d % 2 === 1,
  }),
  'P08 same, 90 days, two receivers': month(undefined, {
    from: -60,
    base: [own(1)],
    orgs: orgs.slice(0, 2),
    skip: (d) => (d + 600) % 4 !== 0,
  }),
  'P09 one stranger network of 70 addresses in a /24 with the own shop as the smallest': month(
    (d) => [
      ...forged(70)
        .filter((i) => (i + d) % 5 === 0)
        .map((i) => none(`198.51.100.${100 + i}`, 2)),
      ...(d === 9 ? [none('198.51.100.40', 3)] : []),
    ],
  ),
  'P10 weekly reports of one receiver, service failed until the end of the last week': [
    ...month(),
    ...[0, 7, 14, 21].map(
      (d): Pair => [
        `w${d}.xml`,
        xml({
          org: 'weekly.test',
          id: `w${d}`,
          begin: T0 + d * D,
          end: T0 + (d + 7) * D - 1,
          rows: [row('198.51.100.40', 5, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })],
        }),
      ],
    ),
  ],
  'P11 ordinary company: shop unidentified, newsletter signs as itself, monthly invoices, 40 forged networks, a list, a forwarder':
    month(
      (d) => [
        shop(),
        ...inv(d),
        row('203.0.113.20', 30, 'fail', 'fail', {
          dkim: [['newsletter.test', 'pass']],
          spf: [['bounce.newsletter.test', 'pass']],
        }),
        ...forg(d),
        ...(d % 5
          ? []
          : [
              row('198.51.102.60', 2, 'fail', 'fail', {
                dkim: [['example.com', 'fail']],
                spf: [['lists.example.net', 'pass']],
              }),
            ]),
        row('198.51.103.61', 2, 'pass', 'fail', { dkim: [['example.com', 'pass']] }),
      ],
      { base: [own()] },
    ),
  'P12 own shop from pay.example.com with 40 messages between four strangers': month((d) => [
    ...forged(4)
      .map((i) => (d % 5 ? null : none(net(i), 1)))
      .filter((item): item is SetRow => item !== null),
    ...(d === 5 ? [none('198.51.101.9', 13, { from: 'pay.example.com' })] : []),
  ]),
  'Q01 own server fails once between three forged networks': month((d) => [
    ...forged(3)
      .filter((i) => (i + d) % 6 === 0)
      .map((i) => none(net(i), 1)),
    ...(d === 4 ? [none('192.0.2.10', 1)] : []),
  ]),
  'Q02 one stranger network sends more than fifty messages between three small ones': month((d) => [
    ...forged(4)
      .map((i) => (i === 0 ? none(net(i), 1) : (i + d) % 6 === 0 ? none(net(i), 1) : null))
      .filter((item): item is SetRow => item !== null),
  ]),
  'Q03 own service passed until day 20, fails from day 21 on, nothing passes after': month((d) => [
    row('198.51.100.50', 10, d < 21 ? 'pass' : 'fail', 'fail', {
      dkim: [[d < 21 ? 'example.com' : 'invoice.test', 'pass']],
    }),
  ]),
  'R1 invoices from the own server fail on 1 December, only other mail of that server passes later':
    month((d) => (d === 3 ? [none('192.0.2.10', 40)] : [])),
  'R2 same address, payroll with From pay.example.com fails on 1 December, other From passes later':
    month((d) =>
      d === 3
        ? [
            row('192.0.2.10', 60, 'fail', 'fail', {
              from: 'pay.example.com',
              dkim: [['payroll.test', 'pass']],
            }),
          ]
        : [],
    ),
  'R3 monthly campaign of the newsletter fails, its daily mail passes from another address': month(
    (d) =>
      d === 5
        ? [row('203.0.113.21', 900, 'fail', 'fail', { dkim: [['newsletter.test', 'pass']] })]
        : [],
    { base: [own(), dual(30)] },
  ),
  'R6 sixty strangers that each send 9 messages on one day': month((d) =>
    forged(60)
      .filter((i) => i % 30 === d)
      .map((i) => none(net(i), 3)),
  ),
  'R7 two programs behind one service, one repaired, the other has not sent since': month((d) => [
    ...(d < 15
      ? [
          row('198.51.100.40', 5, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] }),
          ...(d === 4
            ? [row('198.51.100.41', 90, 'fail', 'fail', { dkim: [['invoice.test', 'pass']] })]
            : []),
        ]
      : [
          row('198.51.100.40', 5, 'pass', 'fail', {
            dkim: [
              ['invoice.test', 'pass'],
              ['example.com', 'pass'],
            ],
          }),
        ]),
  ]),
  'Q04 own network with pay.example.com in From, many days with few messages, between three strangers':
    month((d) => [
      ...forged(3)
        .filter((i) => (i + d) % 6 === 0)
        .map((i) => none(net(i), 1)),
      ...((d + 7) % 6 === 0 ? [none('198.51.101.9', 1, { from: 'pay.example.com' })] : []),
    ]),
  'Q05 one receiver states the alignment in half of its reports and leaves it out in the others':
    month(undefined, { spec: (d) => (d % 2 ? { adkim: null, aspf: null } : {}) }),
  'Q06 payroll from pay.example.com fails until day 14, the same address passes later with another From':
    month((d) => [
      row(
        '198.51.100.70',
        10,
        d < 15 ? 'fail' : 'pass',
        'fail',
        d < 15
          ? { from: 'pay.example.com', dkim: [['payroll.test', 'pass']] }
          : {
              dkim: [
                ['payroll.test', 'pass'],
                ['example.com', 'pass'],
              ],
            },
      ),
    ]),
  'S1 own shop and payroll fail on one server, only the shop is repaired and seen again': month(
    (d) => [
      ...(d < 14
        ? [none('198.51.100.40', 10)]
        : [row('198.51.100.40', 10, 'pass', 'pass', { dkim: [['example.com', 'pass']] })]),
      ...(d === 3 ? [none('198.51.100.40', 25, { from: 'pay.example.com' })] : []),
    ],
  ),
  'S2 the same with one From: invoices fail once from a new server, daily mail moves to it later':
    month((d) =>
      d === 3
        ? [none('198.51.100.40', 40)]
        : d > 10
          ? [row('198.51.100.40', 10, 'pass', 'pass', { dkim: [['example.com', 'pass']] })]
          : [],
    ),
  'S6 clean repair': month((d) => [
    row('198.51.100.40', 5, d < 14 ? 'fail' : 'pass', 'fail', {
      dkim: [['invoice.test', 'pass'], ...(d < 14 ? [] : [['example.com', 'pass'] as const])],
    }),
  ]),
  'T1 three From domains fail at one address, all three are repaired': month((d) =>
    ['example.com', 'pay.example.com', 'hr.example.com'].map((from) =>
      row('198.51.100.40', 4, d < 14 ? 'fail' : 'pass', 'fail', {
        from,
        dkim: [['invoice.test', 'pass'], ...(d < 14 ? [] : [['example.com', 'pass'] as const])],
      }),
    ),
  ),
  'T2 three From domains fail at one address, two are repaired and the third is never seen again':
    month((d) => [
      ...['example.com', 'pay.example.com'].map((from) =>
        row('198.51.100.40', 4, d < 14 ? 'fail' : 'pass', 'fail', {
          from,
          dkim: [['invoice.test', 'pass'], ...(d < 14 ? [] : [['example.com', 'pass'] as const])],
        }),
      ),
      ...(d === 3
        ? [
            row('198.51.100.40', 4, 'fail', 'fail', {
              from: 'hr.example.com',
              dkim: [['invoice.test', 'pass']],
            }),
          ]
        : []),
    ]),
  'T3 four From domains fail at one address, the fourth is never seen passing': month((d) => [
    ...['example.com', 'pay.example.com', 'hr.example.com'].map((from) =>
      row('198.51.100.40', 4, d < 14 ? 'fail' : 'pass', 'fail', {
        from,
        dkim: [['invoice.test', 'pass'], ...(d < 14 ? [] : [['example.com', 'pass'] as const])],
      }),
    ),
    ...(d === 3
      ? [
          row('198.51.100.40', 4, 'fail', 'fail', {
            from: 'shop.example.com',
            dkim: [['invoice.test', 'pass']],
          }),
        ]
      : []),
  ]),
};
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

  ...second,
  ...third,
};
