import { expect, test } from 'vitest';
import { analyze } from '../../src/analyze.ts';
import { ingest, type Limits, limits } from '../../src/ingest.ts';
import { aligned, bytes, eml, gzip, source, xml, zip } from '../support/generate.ts';

const one = (id: string, extra = {}) => bytes(xml({ id, rows: [aligned], ...extra }));
const statuses = (data: Awaited<ReturnType<typeof ingest>>) =>
  data.files.map((file) => `${file.status}: ${file.name}`);

test('xml, gzip, zip and mail are all read', async () => {
  const data = await ingest([
    source('plain/a.xml', one('a')),
    source('plain/b.xml.gz', await gzip(one('b'))),
    source('plain/c.zip', await zip([{ name: 'c.xml', data: one('c') }])),
    source(
      'plain/d.eml',
      eml('Receiver <noreply@receiver-a.test>', [
        { name: 'd.xml.gz', type: 'application/octet-stream', data: await gzip(one('d')) },
      ]),
    ),
    source(
      'plain/e.eml',
      eml('noreply@receiver-a.test', [
        {
          name: 'e.zip',
          type: 'application/zip',
          data: await zip([{ name: 'e.xml', data: one('e') }]),
        },
      ]),
    ),
    source('plain/f', one('f')),
    source('plain/g.xml.gz', await gzip(bytes(`\uFEFF${xml({ id: 'g', rows: [aligned] })}`))),
  ]);
  expect(data.reports.map((report) => report.id).sort()).toEqual([
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
    'g',
  ]);
  expect(data.files.every((file) => file.status === 'read')).toBe(true);
  expect(data.reports.find((report) => report.id === 'd')?.via).toBe('noreply@receiver-a.test');
  expect(data.files.find((file) => file.name.includes('c.zip'))?.name).toBe('plain/c.zip > c.xml');
});

test('a report is recognised by its first bytes, not by its name', async () => {
  const data = await ingest([
    source('x.pdf', await gzip(one('a'))),
    source('y.zip', one('b')),
    source('z.xml', await zip([{ name: 'z.xml', data: one('c') }])),
  ]);
  expect(data.reports).toHaveLength(3);
});

test('the same report twice is counted once, whichever way it is packed, and both files are named', async () => {
  const text = one('same');
  const data = await ingest([
    source('1.xml', text),
    source('2.xml.gz', await gzip(text)),
    source('3.zip', await zip([{ name: 'r.xml', data: text }])),
    source('4.eml', eml('a@receiver-a.test', [{ name: 'r.xml', type: 'text/xml', data: text }])),
  ]);
  expect(data.reports).toHaveLength(1);
  expect(data.files.filter((file) => file.status === 'duplicate')).toHaveLength(3);
  expect(
    data.files
      .filter((file) => file.status === 'duplicate')
      .every((file) => /same report as 1\.xml, counted once/.test(file.detail)),
  ).toBe(true);
  expect([...data.records.values()].reduce((sum, line) => sum + line.count, 0)).toBe(100);
});

test('the same id with other content counts as a report of its own, and is named', async () => {
  const data = await ingest([
    source('1.xml', one('x')),
    source('2.xml', bytes(xml({ id: 'x', rows: [{ ...aligned, count: 5 }] }))),
  ]);
  expect(data.reports).toHaveLength(2);
  expect(data.reports[1]?.conflict).toBe('1.xml');
  expect(data.files[1]).toMatchObject({ status: 'read' });
  expect(data.files[1]?.detail).toMatch(
    /same id as 1\.xml with other content, counted as a report of its own/,
  );
});

test('another organisation or domain with the same id is not a double', async () => {
  const data = await ingest([
    source('1.xml', one('x')),
    source('2.xml', one('x', { org: 'receiver-b.test' })),
    source('3.xml', one('x', { domain: 'example.org' })),
  ]);
  expect(data.reports).toHaveLength(3);
});

test('the organisation is compared without regard to capitals', async () => {
  const data = await ingest([
    source('1.xml', one('x', { org: 'Receiver-A.test' })),
    source('2.xml', one('x', { org: 'receiver-a.TEST' })),
  ]);
  expect(data.reports).toHaveLength(2);
  expect(data.reports[1]?.conflict).toBe('1.xml');
});

test('files are read in name order, so the first of a double is the same on every run', async () => {
  const first = await ingest([source('b.xml', one('x')), source('a.xml', one('x'))]);
  expect(statuses(first)).toEqual(['read: a.xml', 'duplicate: b.xml']);
});

test('what cannot be read is named with the reason, and counts as not read', async () => {
  const good = await gzip(one('a'));
  const data = await ingest(
    [
      source('cut.xml.gz', good.slice(0, good.length - 30)),
      source('cut.xml', one('b').slice(0, 300)),
      source('zero.xml.gz', new Uint8Array(0)),
      source('word.msg', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4])),
      source('rows.xml', bytes(xml({ rows: [aligned, aligned, aligned], id: 'rows' }))),
      source('half.zip', (await zip([{ name: 'a.xml', data: one('c') }])).slice(0, 60)),
      source('weird.xml', bytes('<html><body>not mine</body></html>')),
      source(
        'mail.eml',
        eml('a@receiver-a.test', [
          {
            name: 'broken.zip',
            type: 'application/zip',
            data: new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]),
          },
        ]),
      ),
    ],
    undefined,
    { ...limits, rows: 2 },
  );
  const result = (name: string) => data.files.find((file) => file.name === name);
  expect(result('cut.xml')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/cut off/),
  });
  expect(result('cut.xml.gz')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/damaged or cut off/),
  });
  expect(result('half.zip')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/no end record/),
  });
  expect(result('mail.eml > broken.zip')).toMatchObject({ status: 'failed' });
  expect(result('rows.xml')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/more than 2 rows/),
  });
  expect(result('weird.xml')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/root element is html/),
  });
  expect(result('word.msg')).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/save the mail as \.eml/),
  });
  expect(result('zero.xml.gz')).toMatchObject({ status: 'failed', detail: 'the file is empty' });
  expect(data.reports).toHaveLength(0);
  expect(data.files).toHaveLength(8);
});

test('what is not a report is named and left out, and does not count as a failure', async () => {
  const data = await ingest([
    source('notes.txt', bytes('remember the milk')),
    source('logo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])),
    source('summary.pdf', bytes('%PDF-1.7 x')),
    source('tls.json', bytes('{"organization-name":"x"}')),
    source('tls.json.gz', await gzip(bytes('{"organization-name":"x"}'))),
    source('plain.txt', bytes('From: a@receiver-a.test\r\nSubject: hi\r\n\r\nno attachment\r\n')),
    source('chat.eml', bytes('From: a@receiver-a.test\r\nSubject: lunch\r\n\r\nno attachment\r\n')),
    source(
      'lost.eml',
      bytes(
        'From: a@receiver-a.test\r\nSubject: Report domain: example.com\r\n\r\nno attachment\r\n',
      ),
    ),
    source('ok.xml', one('ok')),
  ]);
  expect(
    data.files
      .filter((file) => file.status === 'skipped')
      .map((file) => file.name)
      .sort(),
  ).toEqual(['logo.png', 'notes.txt', 'plain.txt', 'summary.pdf', 'tls.json', 'tls.json.gz']);
  expect(
    data.files
      .filter((file) => file.status === 'failed')
      .map((file) => file.name)
      .sort(),
  ).toEqual(['chat.eml', 'lost.eml']);
  expect(data.files.find((file) => file.name === 'lost.eml')?.detail).toMatch(
    /^the mail has no attachment/,
  );
});

test('a file that is named like a report but is something else is a failure', async () => {
  const data = await ingest([
    source('report.gz', bytes('just text')),
    source('report.pdf.zip', bytes('%PDF-1.7 x')),
  ]);
  expect(data.files.map((file) => file.status)).toEqual(['failed', 'failed']);
});

test('the metadata of macOS in a zip file is named and left out', async () => {
  const data = await ingest([
    source(
      'm.zip',
      await zip([
        { name: '__MACOSX/._a.xml', data: bytes('junk') },
        { name: 'dir/.DS_Store', data: bytes('junk') },
        { name: 'a.xml', data: one('a') },
      ]),
    ),
  ]);
  expect(data.files.filter((file) => file.status === 'skipped')).toHaveLength(2);
  expect(data.reports).toHaveLength(1);
});

test('names and values from a stranger are written out in every place a person reads', async () => {
  const hostile = 'a\u202Eb\nc';
  const data = await ingest([
    source(
      `dir/${hostile}.xml`,
      bytes(xml({ id: hostile, org: hostile, email: hostile, rows: [aligned] })),
    ),
  ]);
  const text = JSON.stringify([data.files, data.reports]);
  expect(text).not.toMatch(/\\u202e/i);
  expect(text).toContain('a<U+202E>b<U+000A>c');
  expect(data.reports[0]?.org).toBe('a<U+202E>b<U+000A>c');
});

test('a zip file inside a zip file and files nested too deep are not opened', async () => {
  const inner = await zip([{ name: 'a.xml', data: one('a') }]);
  const twice = await zip([{ name: 'inner.zip', data: inner }]);
  let deep = one('d');
  for (let level = 0; level < 7; level += 1) {
    deep = await gzip(deep);
  }
  const data = await ingest([source('twice.zip', twice), source('deep.gz', deep)]);
  expect(data.files.map((file) => `${file.status}|${file.detail}`)).toEqual([
    expect.stringMatching(/^failed\|files inside files go deeper/),
    expect.stringMatching(/^failed\|a zip file inside a zip file/),
  ]);
  expect(data.reports).toHaveLength(0);
});

test('a file past the limit is named, and so is every limit that cuts something off', async () => {
  const small: Limits = { ...limits, files: 2, input: 500, entries: 2, attachments: 1 };
  const many = await zip(
    [1, 2, 3].map((number) => ({ name: `${number}.xml`, data: one(`z${number}`) })),
  );
  const mail = eml('a@receiver-a.test', [
    { name: '1.xml', type: 'text/xml', data: one('m1') },
    { name: '2.xml', type: 'text/xml', data: one('m2') },
  ]);
  const data = await ingest(
    [
      source('a-big.xml', new Uint8Array(1000)),
      source('b-big.pdf', new Uint8Array(1000)),
      source('c-zip.zip', many),
      source('d-mail.eml', mail),
      source('e-last.xml', one('last')),
    ],
    undefined,
    { ...small, input: 5000 },
  );
  expect(data.files.find((file) => file.name === 'the rest of the files')?.status).toBe('failed');
  const big = await ingest(
    [source('a.xml', new Uint8Array(1000)), source('b.pdf', new Uint8Array(1000))],
    undefined,
    small,
  );
  expect(big.files.map((file) => file.status)).toEqual(['failed', 'skipped']);
  expect(big.files[0]?.detail).toMatch(/more than the limit/);
  const crowded = await ingest([source('c.zip', many), source('d.eml', mail)], undefined, {
    ...limits,
    entries: 2,
    attachments: 1,
  });
  expect(
    crowded.files.filter((file) => file.status === 'failed').map((file) => file.detail),
  ).toEqual([
    expect.stringMatching(/1 more files in the zip file/),
    expect.stringMatching(/1 more attachments/),
  ]);
  expect(crowded.reports).toHaveLength(3);
});

test('a file that unpacks to too much is named, and the total of all files is limited too', async () => {
  const bomb = await gzip(new Uint8Array(40 * 1024 * 1024));
  const data = await ingest([source('bomb.xml.gz', bomb), source('ok.xml', one('ok'))], undefined, {
    ...limits,
    unpacked: 4 * 1024 * 1024,
  });
  expect(data.files[0]).toMatchObject({
    name: 'bomb.xml.gz',
    status: 'failed',
    detail: 'it unpacks to more than 4 MiB',
  });
  expect(data.reports).toHaveLength(1);
  const text = await gzip(bytes(xml({ rows: [aligned] })));
  const budget = await ingest(
    [source('1.xml.gz', text), source('2.xml.gz', text), source('3.xml.gz', text)],
    undefined,
    { ...limits, total: 1500 },
  );
  expect(budget.files.map((file) => file.status)).toEqual(['read', 'failed', 'failed']);
  expect(budget.files[2]?.detail).toMatch(/all files together passed/);
});

test('too many different records in all reports together is a failure of the report that crosses it', async () => {
  const data = await ingest(
    [
      source('1.xml', one('a')),
      source('2.xml', one('b', { rows: [{ ...aligned, ip: '192.0.2.99' }] })),
    ],
    undefined,
    { ...limits, records: 1 },
  );
  expect(data.files.map((file) => file.status)).toEqual(['read', 'failed']);
  expect(data.reports).toHaveLength(1);
});

test('the answers of messages that are counted add up to the count in the reports', async () => {
  const data = await ingest([
    source(
      '1.xml',
      bytes(xml({ rows: [aligned, { ...aligned, ip: '192.0.2.11' }, { ...aligned, count: 0 }] })),
    ),
  ]);
  expect(analyze(data).domains[0]?.messages).toBe(200);
});

function utf16(text: string, order: 'le' | 'be'): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(2 + text.length * 2);
  out.set(order === 'le' ? [0xff, 0xfe] : [0xfe, 0xff]);
  for (const [index, character] of [...text].entries()) {
    const code = character.charCodeAt(0);
    out.set(order === 'le' ? [code & 255, code >> 8] : [code >> 8, code & 255], 2 + index * 2);
  }
  return out;
}

test('reports in UTF-16 and in a declared encoding are read', async () => {
  const text = (id: string, declaration = '<?xml version="1.0" encoding="UTF-8" ?>') =>
    xml({ rows: [aligned], org: 'Zo\u00eb', id }).replace(
      '<?xml version="1.0" encoding="UTF-8" ?>',
      declaration,
    );
  const latin = Uint8Array.from(
    text('latin', '<?xml version="1.0" encoding="ISO-8859-1"?>'),
    (character) => character.charCodeAt(0),
  );
  const data = await ingest([
    source('a-le.xml', utf16(text('le', ''), 'le')),
    source('b-be.xml', utf16(text('be', ''), 'be')),
    source('c-latin.xml', latin),
    source('d-odd.xml', bytes(text('odd', '<?xml version="1.0" encoding="x-no-such-encoding"?>'))),
  ]);
  expect(data.files.map((file) => file.status)).toEqual(['read', 'read', 'read', 'read']);
  expect(data.reports.map((report) => report.org)).toEqual([
    'Zo\u00eb',
    'Zo\u00eb',
    'Zo\u00eb',
    'Zo\u00eb',
  ]);
});

test('without a way to make a checksum a double is still found', async () => {
  const subtle = Object.getOwnPropertyDescriptor(crypto, 'subtle');
  Object.defineProperty(crypto, 'subtle', { value: undefined, configurable: true });
  try {
    const data = await ingest([
      source('1.xml', one('x')),
      source('2.xml', one('x')),
      source('3.xml', bytes(xml({ id: 'x', rows: [{ ...aligned, count: 7 }] }))),
    ]);
    expect(data.files.map((file) => file.status)).toEqual(['read', 'duplicate', 'read']);
    expect(data.files[1]?.detail).toMatch(/counted once/);
    expect(data.files[2]?.detail).toMatch(/other content/);
  } finally {
    if (subtle === undefined) {
      Reflect.deleteProperty(crypto, 'subtle');
    } else {
      Object.defineProperty(crypto, 'subtle', subtle);
    }
  }
});

test('a file that cannot be read from disk is named with what the browser said', async () => {
  const data = await ingest([
    {
      name: 'gone.xml',
      size: 10,
      read: async () => Promise.reject(new Error('NotReadableError: gone')),
    },
  ]);
  expect(data.files).toEqual([
    {
      name: 'gone.xml',
      status: 'failed',
      detail: 'could not be read (Error: NotReadableError: gone)',
    },
  ]);
  const odd = await ingest([
    { name: 'odd.xml', size: 10, read: async () => Promise.reject('plain') },
  ]);
  expect(odd.files[0]?.detail).toBe('could not be read (unknown error)');
});

test('progress is told for every file', async () => {
  const seen: string[] = [];
  await ingest([source('a.xml', one('a')), source('b.xml', one('b'))], (done, total) =>
    seen.push(`${done}/${total}`),
  );
  expect(seen).toEqual(['1/2', '2/2']);
});

test('a mail that nests parts too deep is named', async () => {
  const nest = Array.from(
    { length: 40 },
    (_, number) => `Content-Type: multipart/mixed; boundary="b${number}"\r\n\r\n--b${number}\r\n`,
  ).join('');
  const data = await ingest([source('deep.eml', bytes(`From: a@receiver-a.test\r\n${nest}`))]);
  expect(data.files[0]).toMatchObject({
    status: 'failed',
    detail: expect.stringMatching(/could not be read/),
  });
});

test('a packed file that is named like a report and holds something else is a failure, and what is named stays safe', async () => {
  const data = await ingest([
    source('a.xml.gz', await gzip(bytes('plain text'))),
    source('b.bin', await gzip(bytes('plain text'))),
    source('c.xml', bytes('<a\u202Eb>x</a\u202Eb>')),
  ]);
  expect(data.files.map((file) => file.status)).toEqual(['failed', 'skipped', 'failed']);
  expect(data.files[2]?.detail).toBe('the root element is a<U+202E>b, not an aggregate report');
});

test('a declaration of UTF-16 above text that is UTF-8, and NUL bytes after the end, are read', async () => {
  const text = xml({ rows: [aligned], id: 'wide' }).replace(
    'encoding="UTF-8"',
    'encoding="utf-16"',
  );
  const padded = new Uint8Array([...bytes(text), 0, 0, 0]);
  const data = await ingest([source('a.xml', padded)]);
  expect(data.files[0]?.status).toBe('read');
});

test('a mailbox file, a zip of saved mails and a report mail that was forwarded as an attachment are read', async () => {
  const report = await gzip(one('inner'));
  const inner = eml('a@receiver-a.test', [
    { name: 'r.xml.gz', type: 'application/gzip', data: report },
  ]);
  const forwarded = eml(
    'me@example.com',
    [{ name: 'Report.eml', type: 'message/rfc822', data: inner }],
    'Fwd: Report',
  );
  const text = (data: Uint8Array) => new TextDecoder('latin1').decode(data);
  const box = bytes(
    `From a@receiver-a.test Mon Nov  2 03:00:00 2026\r\n${text(eml('a@receiver-a.test', [{ name: 'a.xml.gz', type: 'application/gzip', data: await gzip(one('box1')) }]))}\r\nFrom b@receiver-b.test Tue Nov  3 03:00:00 2026\r\n${text(eml('b@receiver-b.test', [{ name: 'b.xml.gz', type: 'application/gzip', data: await gzip(one('box2', { org: 'receiver-b.test' })) }]))}`,
  );
  const mails = await zip([{ name: 'saved/m.eml', data: forwarded }]);
  const data = await ingest([source('Reports.mbox', box), source('mails.zip', mails)]);
  expect(data.reports.map((item) => item.id).sort()).toEqual(['box1', 'box2', 'inner']);
  expect(data.files.every((file) => file.status === 'read')).toBe(true);
  expect(data.files.map((file) => file.name)).toContain('Reports.mbox > mail 2 > b.xml.gz');
});

test('a mailbox file with more mails than the limit names the rest', async () => {
  const one = (number: number) =>
    `From a@b.test Mon Nov  2 03:00:00 2026\r\nFrom: a@b.test\r\nSubject: ${number}\r\n\r\ntext\r\n`;
  const data = await ingest([source('x.mbox', bytes([1, 2, 3].map(one).join('')))], undefined, {
    ...limits,
    messages: 2,
  });
  expect(
    data.files.some(
      (file) => file.status === 'failed' && /1 more mails than the limit of 2/.test(file.detail),
    ),
  ).toBe(true);
});

test('files inside files are read down to six levels and not deeper', async () => {
  const wrap = async (levels: number) => {
    let data = one('deep');
    for (let level = 0; level < levels; level += 1) {
      data = await gzip(data);
    }
    return data;
  };
  const five = await ingest([source('five.gz', await wrap(5))]);
  expect(five.files[0]?.status).toBe('read');
  const six = await ingest([source('six.gz', await wrap(6))]);
  expect(six.files[0]).toMatchObject({
    status: 'failed',
    detail: 'files inside files go deeper than 6 levels',
  });
});

test('a mailbox restores the lines that it quoted, and splits only where a header follows', async () => {
  const report = xml({ rows: [aligned], id: 'FROMID' }).replace(
    '<report_id>FROMID</report_id>',
    '<report_id>\n>From restored\n</report_id>',
  );
  const mail = (body: string) =>
    `From a@receiver-a.test Mon Nov  2 03:00:00 2026\r\nFrom: a@receiver-a.test\r\nSubject: Report domain: example.com\r\nMIME-Version: 1.0\r\nContent-Type: text/xml; name="r.xml"\r\nContent-Disposition: attachment; filename="r.xml"\r\n\r\n${body}\r\n`;
  const data = await ingest([source('box.mbox', bytes(mail(report)))]);
  expect(data.reports[0]?.id).toBe('From restored');
  const plain = xml({ rows: [aligned], id: 'plain' });
  const split = await ingest([
    source(
      'apart.mbox',
      bytes(mail(`${plain}\n<!--\nFrom scratch we built this\nnot a header line\n-->\n`)),
    ),
  ]);
  expect(split.files.map((file) => file.status)).toEqual(['read']);
});

test('a mail in a mailbox that has no attachment is named and left out, and does not stop the answer', async () => {
  const box = bytes(
    'From a@b.test Mon Nov  2 03:00:00 2026\r\nFrom: a@b.test\r\nSubject: Quarterly report ready?\r\n\r\nyes\r\n',
  );
  const data = await ingest([source('chat.mbox', box)]);
  expect(data.files).toMatchObject([{ status: 'skipped', name: 'chat.mbox > mail 1' }]);
});

test('in a mailbox a report mail that lost its attachment is unread, and a mail about something else is not', async () => {
  const box = (subject: string) =>
    bytes(
      `From a@b.test Mon Nov  2 03:00:00 2026\r\nFrom: a@b.test\r\nSubject: ${subject}\r\n\r\ntext\r\n`,
    );
  const lost = await ingest([
    source('a.mbox', box('Report Domain: example.com Submitter: receiver-a.test Report-ID: 1')),
  ]);
  expect(lost.files[0]).toMatchObject({ status: 'failed' });
  const other = await ingest([source('b.mbox', box('Quarterly report ready?'))]);
  expect(other.files[0]).toMatchObject({ status: 'skipped' });
});
