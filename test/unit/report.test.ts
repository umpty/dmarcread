import { expect, test } from 'vitest';
import { Refused } from '../../src/refuse.ts';
import { parseReport } from '../../src/report.ts';
import { aligned, day, start, xml } from '../support/generate.ts';

const limits = { rows: 1000 };

function refusal(text: string, message?: RegExp): void {
  try {
    parseReport(text, limits);
  } catch (error) {
    expect(error).toBeInstanceOf(Refused);
    if (message !== undefined) {
      expect(error).toMatchObject({ message: expect.stringMatching(message) });
    }
    return;
  }
  throw new Error('accepted');
}

test('the old format without a name space', () => {
  const report = parseReport(xml({ rows: [aligned], p: 'quarantine', adkim: 's' }), limits);
  expect(report.org).toBe('receiver-a.test');
  expect(report.policy).toMatchObject({
    domain: 'example.com',
    p: 'quarantine',
    adkim: 's',
    aspf: 'r',
    pct: '100',
  });
  expect(report.begin).toBe(start);
  expect(report.rows[0]).toMatchObject({
    ip: '192.0.2.10',
    count: 100,
    dkim: 'pass',
    spf: 'pass',
    headerFrom: 'example.com',
  });
  expect(report.rows[0]?.dkimResults).toEqual([
    { domain: 'example.com', detail: 's1', result: 'pass' },
  ]);
});

test('the format of RFC 9990 with its name space, testing and np', () => {
  const report = parseReport(xml({ rows: [aligned], style: 'rfc9990', p: 'reject' }), limits);
  expect(report.policy).toMatchObject({ p: 'reject', np: 'none', testing: 'n' });
  expect(report.rows).toHaveLength(1);
});

test('spaces, line breaks and capitals around values do not matter', () => {
  const report = parseReport(
    xml({
      style: 'padded',
      domain: 'Example.COM.',
      rows: [
        {
          ...aligned,
          dkim: 'Pass',
          spf: ' FAIL ',
          dkimAuth: [{ domain: ' Mail.Example.com. ', result: 'Pass' }],
        },
      ],
    }),
    limits,
  );
  expect(report.policy.domain).toBe('example.com');
  expect(report.rows[0]).toMatchObject({ count: 100, dkim: 'pass', spf: 'fail' });
  expect(report.rows[0]?.dkimResults[0]).toMatchObject({
    domain: 'mail.example.com',
    result: 'pass',
  });
});

test('reasons are read, and an empty one is not a reason', () => {
  const text = xml({
    rows: [{ ...aligned, dkim: 'fail', spf: 'fail', reason: 'mailing_list' }],
  }).replace('</policy_evaluated>', '<reason></reason></policy_evaluated>');
  expect(parseReport(text, limits).rows[0]?.reasons).toEqual(['mailing_list']);
});

test('a value of a stranger is cut to a fixed length', () => {
  const report = parseReport(xml({ org: 'x'.repeat(100_000), rows: [aligned] }), limits);
  expect(report.org.length).toBe(512);
});

test('markup in a value stays text', () => {
  const report = parseReport(xml({ org: '<img src=x onerror=alert(1)>', rows: [aligned] }), limits);
  expect(report.org).toBe('<img src=x onerror=alert(1)>');
});

test('a count that is not a whole number up to a billion is refused, and so is a report that does not say', () => {
  for (const count of ['-1', '1.5', 'many', '', '1e3', '1000000001', '99999999999']) {
    refusal(xml({ rows: [{ ...aligned, count }] }), /count/);
  }
  refusal(
    xml({ rows: [{ ...aligned, dkim: '', spf: '' }] })
      .replace('<dkim></dkim>', '')
      .replace('<spf></spf>', ''),
    /whether DKIM or SPF/,
  );
});

test('a period that is not a number, ends before it starts or is longer than a year is refused', () => {
  refusal(xml({ rows: [aligned], begin: 'yesterday' }), /start/);
  refusal(xml({ rows: [aligned], end: '-5' }), /end/);
  refusal(xml({ rows: [aligned], begin: start + day, end: start }), /ends before/);
  refusal(xml({ rows: [aligned], begin: start, end: start + 400 * day }), /longer than a year/);
});

test('a report without a domain is refused', () => {
  refusal(xml({ rows: [aligned], domain: '' }), /no domain/);
});

test('more rows than the limit are refused', () => {
  const rows = Array.from({ length: 11 }, () => aligned);
  expect(() => parseReport(xml({ rows }), { rows: 10 })).toThrow(/more than 10 rows/);
  expect(parseReport(xml({ rows: rows.slice(1) }), { rows: 10 }).rows).toHaveLength(10);
});

test('a document of another kind is named by its root and is not an error of a report', () => {
  try {
    parseReport('<html><body>hi</body></html>', limits);
  } catch (error) {
    expect(error).toBeInstanceOf(Refused);
    expect(error).toMatchObject({ report: false, message: expect.stringMatching(/html/) });
    return;
  }
  throw new Error('accepted');
});

test('a report with an error element keeps the error', () => {
  const text = xml({ rows: [aligned] }).replace(
    '</report_metadata>',
    '<error>too big</error></report_metadata>',
  );
  expect(parseReport(text, limits).errors).toEqual(['too big']);
});
