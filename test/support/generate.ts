import { crc32 } from '../../src/zip.ts';

type Auth = { readonly domain: string; readonly result: string; readonly selector?: string };

export type RowSpec = {
  readonly ip: string;
  readonly count: number | string;
  readonly dkim: string;
  readonly spf: string;
  readonly disposition?: string;
  readonly reason?: string;
  readonly headerFrom?: string;
  readonly envelopeFrom?: string;
  readonly dkimAuth?: readonly Auth[];
  readonly spfAuth?: readonly Auth[];
};

export type Spec = {
  readonly domain?: string;
  readonly org?: string;
  readonly email?: string;
  readonly id?: string;
  readonly begin?: number | string;
  readonly end?: number | string;
  readonly p?: string;
  readonly adkim?: string;
  readonly aspf?: string;
  readonly style?: 'plain' | 'rfc9990' | 'padded';
  readonly rows: readonly RowSpec[];
};

export const day = 86400;
export const start = Date.UTC(2026, 10, 1) / 1000;

function entities(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function xml(spec: Spec): string {
  const domain = spec.domain ?? 'example.com';
  const style = spec.style ?? 'plain';
  const pad = (value: string | number) => (style === 'padded' ? `\n   ${value}  ` : String(value));
  const tag = (name: string, value: string | number | undefined) =>
    value === undefined
      ? ''
      : `<${name}>${pad(typeof value === 'string' ? entities(value) : value)}</${name}>`;
  const results = (kind: 'dkim' | 'spf', list: readonly Auth[] = []) =>
    list
      .map(
        (item) =>
          `<${kind}>${tag('domain', item.domain)}${kind === 'dkim' ? tag('selector', item.selector ?? 's1') : tag('scope', 'mfrom')}${tag('result', item.result)}</${kind}>`,
      )
      .join('');
  const rows = spec.rows
    .map(
      (row) =>
        `<record><row>${tag('source_ip', row.ip)}${tag('count', row.count)}<policy_evaluated>${tag('disposition', row.disposition ?? 'none')}${tag('dkim', row.dkim)}${tag('spf', row.spf)}${row.reason === undefined ? '' : `<reason>${tag('type', row.reason)}</reason>`}</policy_evaluated></row><identifiers>${tag('header_from', row.headerFrom ?? domain)}${tag('envelope_from', row.envelopeFrom ?? domain)}</identifiers><auth_results>${results('dkim', row.dkimAuth)}${results('spf', row.spfAuth)}</auth_results></record>`,
    )
    .join('\n');
  const open =
    style === 'rfc9990' ? '<feedback xmlns="urn:ietf:params:xml:ns:dmarc-2.0">' : '<feedback>';
  const published =
    style === 'rfc9990'
      ? `${tag('domain', domain)}${tag('p', spec.p ?? 'none')}${tag('np', 'none')}${tag('testing', 'n')}${tag('discovery_method', 'treewalk')}`
      : `${tag('domain', domain)}${tag('adkim', spec.adkim ?? 'r')}${tag('aspf', spec.aspf ?? 'r')}${tag('p', spec.p ?? 'none')}${tag('pct', 100)}`;
  return `<?xml version="1.0" encoding="UTF-8" ?>\n${open}${tag('version', style === 'rfc9990' ? '2.0' : '1.0')}<report_metadata>${tag('org_name', spec.org ?? 'receiver-a.test')}${tag('email', spec.email ?? 'reports@receiver-a.test')}${tag('report_id', spec.id ?? 'r1')}<date_range>${tag('begin', spec.begin ?? start)}${tag('end', spec.end ?? start + day - 1)}</date_range></report_metadata><policy_published>${published}</policy_published>\n${rows}\n</feedback>\n`;
}

export function bytes(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

async function pipe(
  data: Uint8Array<ArrayBuffer>,
  stream: CompressionStream,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter();
  writer.write(data).catch(() => undefined);
  writer.close().catch(() => undefined);
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export function gzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return pipe(data, new CompressionStream('gzip'));
}

export type Member = {
  readonly name: string;
  readonly data: Uint8Array<ArrayBuffer>;
  readonly stored?: boolean;
};

function join(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function zip(
  members: readonly Member[],
  comment = '',
): Promise<Uint8Array<ArrayBuffer>> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const member of members) {
    const name = bytes(member.name);
    const packed = member.stored
      ? member.data
      : await pipe(member.data, new CompressionStream('deflate-raw'));
    const method = member.stored ? 0 : 8;
    const crc = crc32(member.data);
    const local = new Uint8Array(30 + name.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, method, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, packed.length, true);
    view.setUint32(22, member.data.length, true);
    view.setUint16(26, name.length, true);
    local.set(name, 30);
    locals.push(local, packed);
    const central = new Uint8Array(46 + name.length);
    const cview = new DataView(central.buffer);
    cview.setUint32(0, 0x02014b50, true);
    cview.setUint16(4, 20, true);
    cview.setUint16(6, 20, true);
    cview.setUint16(10, method, true);
    cview.setUint32(16, crc, true);
    cview.setUint32(20, packed.length, true);
    cview.setUint32(24, member.data.length, true);
    cview.setUint16(28, name.length, true);
    cview.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length + packed.length;
  }
  const directory = join(centrals);
  const note = bytes(comment);
  const end = new Uint8Array(22 + note.length);
  const eview = new DataView(end.buffer);
  eview.setUint32(0, 0x06054b50, true);
  eview.setUint16(8, members.length, true);
  eview.setUint16(10, members.length, true);
  eview.setUint32(12, directory.length, true);
  eview.setUint32(16, offset, true);
  eview.setUint16(20, note.length, true);
  end.set(note, 22);
  return join([...locals, directory, end]);
}

function base64(data: Uint8Array): string {
  let text = '';
  for (const byte of data) {
    text += String.fromCharCode(byte);
  }
  return (btoa(text).match(/.{1,76}/g) ?? []).join('\r\n');
}

export type Attachment = {
  readonly name: string;
  readonly type: string;
  readonly data: Uint8Array<ArrayBuffer>;
};

export function eml(
  from: string,
  attachments: readonly Attachment[],
  subject = 'Report domain: example.com',
): Uint8Array<ArrayBuffer> {
  const edge = 'b0undary-test';
  const parts = attachments.map(
    (item) =>
      `--${edge}\r\nContent-Type: ${item.type}; name="${item.name}"\r\nContent-Disposition: attachment; filename="${item.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64(item.data)}\r\n`,
  );
  return bytes(
    `Received: from mail.receiver-a.test (mail.receiver-a.test [192.0.2.55]) by mx.example.com; Mon, 2 Nov 2026 03:00:00 +0000\r\nFrom: ${from}\r\nTo: dmarc@example.com\r\nSubject: ${subject}\r\nDate: Mon, 2 Nov 2026 03:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${edge}"\r\n\r\n--${edge}\r\nContent-Type: text/plain\r\n\r\nThis is a report.\r\n${parts.join('')}--${edge}--\r\n`,
  );
}

export type Scenario = {
  readonly files: { readonly name: string; readonly data: Uint8Array<ArrayBuffer> }[];
  readonly truth: {
    readonly messages: number;
    readonly receivers: number;
    readonly reports: number;
    readonly bySender: Readonly<Record<string, { messages: number; aligned: number }>>;
  };
};

export type Options = {
  readonly days?: number;
  readonly provider?: boolean | number;
  readonly forger?: boolean;
  readonly receivers?: readonly string[];
  readonly skip?: ReadonlySet<string>;
  readonly extra?: (receiver: string, number: number) => readonly RowSpec[];
  readonly spec?: Partial<Spec>;
  readonly from?: number;
};

const forgerNet = [
  '203.0.113.7',
  '203.0.113.19',
  '203.0.113.31',
  '203.0.113.44',
  '203.0.113.58',
  '203.0.113.63',
  '203.0.113.77',
  '203.0.113.90',
  '203.0.113.101',
  '203.0.113.200',
];

/** Three senders, one forger, one report a day from each receiver, and the right answer known. */
export async function scenario(options: Options = {}): Promise<Scenario> {
  const days = options.days ?? 30;
  const receivers = options.receivers ?? ['receiver-a.test', 'receiver-b.test', 'receiver-c.test'];
  const files: Scenario['files'] = [];
  const bySender: Record<string, { messages: number; aligned: number }> = {};
  const add = (sender: string, count: number, aligned: boolean) => {
    const entry = bySender[sender] ?? { messages: 0, aligned: 0 };
    entry.messages += count;
    entry.aligned += aligned ? count : 0;
    bySender[sender] = entry;
  };
  let messages = 0;
  let reports = 0;
  for (let number = 0; number < days; number += 1) {
    for (const receiver of receivers) {
      if (options.skip?.has(`${receiver}:${number}`)) {
        continue;
      }
      const rows: RowSpec[] = [
        {
          ip: '192.0.2.10',
          count: 40 + number,
          dkim: 'pass',
          spf: 'pass',
          dkimAuth: [{ domain: 'mail.example.com', result: 'pass' }],
          spfAuth: [{ domain: 'example.com', result: 'pass' }],
        },
        {
          ip: '198.51.100.20',
          count: 5,
          dkim: 'fail',
          spf: 'pass',
          dkimAuth: [{ domain: 'example.com', result: 'fail' }],
          spfAuth: [{ domain: 'news.example.com', result: 'pass' }],
        },
      ];
      add('mail.example.com', 40 + number, true);
      add('news.example.com', 5, true);
      const provider =
        options.provider === true ||
        (typeof options.provider === 'number' && options.provider === number);
      if (provider) {
        rows.push({
          ip: '198.51.100.99',
          count: 7,
          dkim: 'fail',
          spf: 'fail',
          dkimAuth: [{ domain: 'provider.test', result: 'pass' }],
          spfAuth: [{ domain: 'bounce.provider.test', result: 'pass' }],
        });
        add('provider.test', 7, false);
      }
      if (options.forger !== false) {
        const address = forgerNet[number % forgerNet.length] ?? '203.0.113.7';
        rows.push({ ip: address, count: 3, dkim: 'fail', spf: 'fail', disposition: 'none' });
        add('203.0.113.0/24, unknown', 3, false);
      }
      rows.push(...(options.extra?.(receiver, number) ?? []));
      const count = rows.reduce((sum, row) => sum + Number(row.count), 0);
      messages += count;
      reports += 1;
      const begin = (options.from ?? start) + number * day;
      const spec: Spec = {
        org: receiver,
        email: `reports@${receiver}`,
        id: `${receiver}-${number}`,
        begin,
        end: begin + day - 1,
        rows,
        ...options.spec,
      };
      files.push({
        name: `${receiver}!example.com!${begin}!${begin + day - 1}.xml.gz`,
        data: await gzip(bytes(xml(spec))),
      });
    }
  }
  return { files, truth: { messages, receivers: receivers.length, reports, bySender } };
}

export function source(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): { name: string; size: number; read: () => Promise<Uint8Array<ArrayBuffer>> } {
  return { name, size: data.length, read: async () => data };
}

export const aligned: RowSpec = {
  ip: '192.0.2.10',
  count: 100,
  dkim: 'pass',
  spf: 'pass',
  dkimAuth: [{ domain: 'example.com', result: 'pass' }],
  spfAuth: [{ domain: 'example.com', result: 'pass' }],
};
