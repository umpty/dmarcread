import PostalMime from 'postal-mime';
import { inflate } from './inflate.ts';
import { address } from './ip.ts';
import { Refused } from './refuse.ts';
import { parseReport, type Report } from './report.ts';
import { safe } from './safe.ts';
import { looksLikeReport, sniff } from './sniff.ts';
import { entries, extract } from './zip.ts';

export type Limits = {
  readonly files: number;
  readonly input: number;
  readonly unpacked: number;
  readonly total: number;
  readonly rows: number;
  readonly records: number;
  readonly entries: number;
  readonly attachments: number;
  readonly depth: number;
  readonly messages: number;
};

export const limits: Limits = {
  files: 20_000,
  input: 50 * 1024 * 1024,
  unpacked: 64 * 1024 * 1024,
  total: 4 * 1024 * 1024 * 1024,
  rows: 250_000,
  records: 1_000_000,
  entries: 1000,
  attachments: 50,
  depth: 6,
  messages: 5000,
};

export type Source = {
  readonly name: string;
  readonly size: number;
  readonly read: () => Promise<Uint8Array<ArrayBuffer>>;
};

type Status = 'read' | 'duplicate' | 'skipped' | 'failed';

export type FileStatus = {
  readonly name: string;
  readonly status: Status;
  readonly detail: string;
};

export type Line = {
  readonly domain: string;
  readonly day: number;
  readonly end: number;
  readonly org: string;
  readonly ip: string;
  readonly network: string;
  readonly sender: string;
  readonly identity: 'dkim' | 'spf' | 'none';
  readonly count: number;
  readonly aligned: boolean;
  readonly explained: boolean;
  readonly ownFailed: boolean;
  readonly odd: boolean;
  readonly mode: string;
  readonly dkim: string;
  readonly spf: string;
  readonly disposition: string;
  readonly reasons: string;
  readonly headerFrom: string;
  readonly envelopeFrom: string;
  readonly dkimAuth: string;
  readonly spfAuth: string;
};

export type ReportInfo = {
  readonly domain: string;
  readonly org: string;
  readonly email: string;
  readonly id: string;
  readonly begin: number;
  readonly end: number;
  readonly rows: number;
  readonly messages: number;
  readonly source: string;
  readonly via: string;
  readonly errors: readonly string[];
  readonly conflict: string;
  readonly p: string;
  readonly sp: string;
  readonly np: string;
  readonly pct: string;
  readonly adkim: string;
  readonly aspf: string;
  readonly testing: string;
};

export type Dataset = {
  readonly reports: ReportInfo[];
  readonly records: Map<string, Line>;
  readonly files: FileStatus[];
};

const explainedReasons = new Set(['mailing_list', 'trusted_forwarder']);

type Context = {
  readonly limits: Limits;
  readonly data: Dataset;
  readonly seen: Map<string, { readonly hashes: Set<string>; readonly name: string }>;
  unpacked: number;
};

const ignore = '__macosx/';

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (typeof crypto?.subtle?.digest === 'function') {
    return hex(await crypto.subtle.digest('SHA-256', bytes));
  }
  let low = 0x811c9dc5;
  let high = 0x01000193;
  for (const byte of bytes) {
    low = Math.imul(low ^ byte, 0x01000193) >>> 0;
    high = Math.imul(high + byte, 0x85ebca6b) >>> 0;
  }
  return `${low.toString(16)}${high.toString(16)}${bytes.length}`;
}

function decodeText(raw: Uint8Array): string {
  const wide = (raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff);
  let end = raw.length;
  while (!wide && end > 0 && raw[end - 1] === 0) {
    end -= 1;
  }
  const bytes = raw.subarray(0, end);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  const label = /^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(
    new TextDecoder('latin1').decode(bytes.subarray(0, 200)),
  )?.[1];
  try {
    return new TextDecoder(
      label === undefined || /^utf-?(16|32)/i.test(label) ? 'utf-8' : label,
    ).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function related(domain: string, other: string): boolean {
  return (
    other !== '' &&
    (other === domain || other.endsWith(`.${domain}`) || domain.endsWith(`.${other}`))
  );
}

function dayOf(report: Report): number {
  return Math.floor((report.begin + report.end) / 2 / 86400);
}

function fold(report: Report, org: string): Map<string, Line> {
  const out = new Map<string, Line>();
  const day = dayOf(report);
  for (const row of report.rows) {
    if (row.count === 0) {
      continue;
    }
    const where = address(row.ip);
    const dkimPass = row.dkimResults.find((item) => item.result === 'pass' && item.domain !== '');
    const spfPass = row.spfResults.find((item) => item.result === 'pass' && item.domain !== '');
    const identity = dkimPass !== undefined ? 'dkim' : spfPass !== undefined ? 'spf' : 'none';
    const sender = dkimPass?.domain ?? spfPass?.domain ?? `${where.network}, unknown`;
    const aligned = row.dkim === 'pass' || row.spf === 'pass';
    const reasons = [...new Set(row.reasons)].sort().join(',');
    const explained = !aligned && row.reasons.some((reason) => explainedReasons.has(reason));
    const dkimAuth = row.dkimResults
      .map((item) => `${item.domain} ${item.detail} ${item.result}`.replace(/\s+/g, ' ').trim())
      .join('; ');
    const spfAuth = row.spfResults
      .map((item) => `${item.domain} ${item.detail} ${item.result}`.replace(/\s+/g, ' ').trim())
      .join('; ');
    const record: Line = {
      domain: report.policy.domain,
      day,
      end: report.end,
      org,
      ip: where.text,
      network: where.network,
      sender,
      identity,
      count: row.count,
      aligned,
      explained,
      mode: `${report.policy.adkim || '?'}${report.policy.aspf || '?'}`,
      ownFailed: row.dkimResults.some(
        (item) => item.result !== 'pass' && related(report.policy.domain, item.domain),
      ),
      odd:
        aligned &&
        row.dkimResults.length + row.spfResults.length > 0 &&
        !row.dkimResults.some(
          (item) => item.result === 'pass' && related(report.policy.domain, item.domain),
        ) &&
        !row.spfResults.some(
          (item) => item.result === 'pass' && related(report.policy.domain, item.domain),
        ),
      dkim: row.dkim,
      spf: row.spf,
      disposition: row.disposition,
      reasons,
      headerFrom: row.headerFrom,
      envelopeFrom: row.envelopeFrom,
      dkimAuth,
      spfAuth,
    };
    const key = [
      record.domain,
      day,
      org,
      record.ip,
      sender,
      record.dkim,
      record.spf,
      record.disposition,
      reasons,
      record.headerFrom,
      record.envelopeFrom,
      dkimAuth,
      spfAuth,
    ].join('\u0001');
    const before = out.get(key);
    out.set(
      key,
      before === undefined
        ? record
        : { ...before, count: before.count + record.count, end: Math.max(before.end, record.end) },
    );
  }
  return out;
}

async function addReport(
  context: Context,
  name: string,
  via: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const report = parseReport(decodeText(bytes), { rows: context.limits.rows });
  if (report.end > Date.now() / 1000 + 2 * 86400) {
    throw new Refused('the report is dated more than two days ahead, which no receiver does');
  }
  const org = report.org.toLowerCase();
  const digest = await hash(bytes);
  const key =
    report.id === ''
      ? `content\u0000${digest}`
      : `${org}\u0000${report.id}\u0000${report.policy.domain}`;
  const earlier = context.seen.get(key);
  let conflict = '';
  if (earlier?.hashes.has(digest)) {
    context.data.files.push({
      name: safe(name, 300),
      status: 'duplicate',
      detail: `same report as ${safe(earlier.name, 200)}, counted once`,
    });
    return;
  }
  if (earlier !== undefined) {
    conflict = safe(earlier.name, 200);
  }
  const records = fold(report, report.org);
  if (context.data.records.size + records.size > context.limits.records) {
    throw new Refused(
      `more than ${context.limits.records.toLocaleString('en')} different records in all reports together`,
    );
  }
  for (const [recordKey, record] of records) {
    const before = context.data.records.get(recordKey);
    context.data.records.set(
      recordKey,
      before === undefined
        ? record
        : { ...before, count: before.count + record.count, end: Math.max(before.end, record.end) },
    );
  }
  if (earlier === undefined) {
    context.seen.set(key, { hashes: new Set([digest]), name });
  } else {
    earlier.hashes.add(digest);
  }
  let messages = 0;
  for (const row of report.rows) {
    messages += row.count;
  }
  context.data.reports.push({
    domain: report.policy.domain,
    org: safe(report.org, 80),
    email: safe(report.email, 120),
    id: safe(report.id, 120),
    begin: report.begin,
    end: report.end,
    rows: report.rows.length,
    messages,
    source: safe(name, 300),
    via: safe(via, 120),
    errors: report.errors.map((text) => safe(text, 200)),
    conflict,
    p: safe(report.policy.p, 20),
    sp: safe(report.policy.sp, 20),
    np: safe(report.policy.np, 20),
    pct: safe(report.policy.pct, 10),
    adkim: safe(report.policy.adkim, 10),
    aspf: safe(report.policy.aspf, 10),
    testing: safe(report.policy.testing, 10),
  });
  context.data.files.push({
    name: safe(name, 300),
    status: 'read',
    detail:
      `${report.rows.length.toLocaleString('en')} rows, ${messages.toLocaleString('en')} messages` +
      (conflict === ''
        ? ''
        : `, same id as ${conflict} with other content, counted as a report of its own`),
  });
}

async function unpacked(
  context: Context,
  bytes: Uint8Array<ArrayBuffer>,
  format: 'gzip' | 'deflate-raw',
): Promise<Uint8Array<ArrayBuffer>> {
  count(context, 0);
  const out = await inflate(bytes, format, context.limits.unpacked);
  count(context, out.length);
  return out;
}

function count(context: Context, size: number): void {
  context.unpacked += size;
  if (context.unpacked > context.limits.total) {
    throw new Refused(
      `the unpacked data of all files together passed ${Math.floor(context.limits.total / 1024 ** 3)} GiB`,
    );
  }
}

async function handle(
  context: Context,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
  depth: number,
  parent: string,
  via: string,
): Promise<void> {
  try {
    if (depth > context.limits.depth) {
      throw new Refused(`files inside files go deeper than ${context.limits.depth} levels`);
    }
    const found = sniff(bytes, name);
    switch (found.kind) {
      case 'gzip': {
        const out = await unpacked(context, bytes, 'gzip');
        await handle(context, name, out, depth + 1, 'gzip', via);
        return;
      }
      case 'zip': {
        if (parent === 'zip') {
          throw new Refused('a zip file inside a zip file is not opened');
        }
        const { list, more } = entries(bytes, context.limits.entries);
        for (const entry of list) {
          const label = `${name} > ${entry.name}`;
          if (entry.directory) {
            continue;
          }
          if (
            entry.name.toLowerCase().startsWith(ignore) ||
            /(^|\/)\.ds_store$/i.test(entry.name)
          ) {
            context.data.files.push({
              name: safe(label, 300),
              status: 'skipped',
              detail: 'metadata of macOS, not a report',
            });
            continue;
          }
          try {
            count(context, 0);
            const out = await extract(bytes, entry, context.limits.unpacked);
            count(context, out.length);
            await handle(context, label, out, depth + 1, 'zip', via);
          } catch (error) {
            fail(context, label, error);
          }
        }
        if (more > 0) {
          context.data.files.push({
            name: safe(name, 300),
            status: 'failed',
            detail: `${more} more files in the zip file than the limit of ${context.limits.entries}, not read`,
          });
        }
        return;
      }
      case 'mail': {
        const mail = await PostalMime.parse(bytes, {
          maxNestingDepth: 20,
          maxHeadersSize: 1024 * 1024,
          maxPartCount: 500,
          rfc822Attachments: true,
          attachmentEncoding: 'arraybuffer',
        });
        const from = mail.from?.address ?? '';
        const attachments = mail.attachments;
        if (attachments.length === 0) {
          throw new Refused(
            'the mail has no attachment: a mail about a report that lost it is not a report',
            parent === 'mbox'
              ? /report domain:/i.test(mail.subject ?? '') && /submitter/i.test(mail.subject ?? '')
              : looksLikeReport(name) || /report|dmarc|aggregate/i.test(mail.subject ?? ''),
          );
        }
        for (const [number, item] of attachments.entries()) {
          const label = `${name} > ${item.filename ?? `attachment ${number + 1}`}`;
          if (number >= context.limits.attachments) {
            context.data.files.push({
              name: safe(name, 300),
              status: 'failed',
              detail: `${attachments.length - number} more attachments than the limit of ${context.limits.attachments}, not read`,
            });
            break;
          }
          try {
            const content =
              typeof item.content === 'string'
                ? new TextEncoder().encode(item.content)
                : new Uint8Array(item.content);
            await handle(context, label, content, depth + 1, 'mail', from);
          } catch (error) {
            fail(context, label, error);
          }
        }
        return;
      }
      case 'mbox': {
        const text = new TextDecoder('latin1').decode(bytes);
        const parts = text
          .split(/^From \S+ [^\r\n]*\r?\n(?=[\x21-\x39\x3b-\x7e]+:)/m)
          .filter((part) => part.trim() !== '');
        if (parts.length > context.limits.messages) {
          context.data.files.push({
            name: safe(name, 300),
            status: 'failed',
            detail: `${parts.length - context.limits.messages} more mails than the limit of ${context.limits.messages}, not read`,
          });
        }
        for (const [number, part] of parts.slice(0, context.limits.messages).entries()) {
          const raw = Uint8Array.from(part.replace(/^>(>*From )/gm, '$1'), (character) =>
            character.charCodeAt(0),
          );
          await handle(context, `${name} > mail ${number + 1}`, raw, depth + 1, 'mbox', via);
        }
        return;
      }
      case 'xml':
        try {
          await addReport(context, name, via, bytes);
        } catch (error) {
          if (error instanceof Refused && !error.report && looksLikeReport(name)) {
            throw new Refused(error.message, true, { cause: error });
          }
          throw error;
        }
        return;
      case 'json':
        throw new Refused('JSON, such as a TLS report, is not read', false);
      case 'outlook':
        throw new Refused('Outlook .msg files are not read: save the mail as .eml', true);
      case 'other':
        throw new Refused(
          found.label === 'empty' ? 'the file is empty' : `not a DMARC report (${found.label})`,
          looksLikeReport(name) || found.label === 'empty',
        );
    }
  } catch (error) {
    fail(context, name, error);
  }
}

function fail(context: Context, name: string, error: unknown): void {
  if (error instanceof Refused) {
    context.data.files.push({
      name: safe(name, 300),
      status: error.report ? 'failed' : 'skipped',
      detail: safe(error.message, 300),
    });
    return;
  }
  const code =
    error instanceof Error ? safe(`${error.name}: ${error.message}`, 160) : 'unknown error';
  context.data.files.push({
    name: safe(name, 300),
    status: 'failed',
    detail: `could not be read (${code})`,
  });
}

export type Progress = (done: number, total: number) => void;

/** Reads every source, in name order, and says for each file what became of it. */
export async function ingest(
  sources: readonly Source[],
  progress: Progress = () => undefined,
  custom: Limits = limits,
): Promise<Dataset> {
  const context: Context = {
    limits: custom,
    data: { reports: [], records: new Map(), files: [] },
    seen: new Map(),
    unpacked: 0,
  };
  const sorted = [...sources].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const taken = sorted.slice(0, context.limits.files);
  if (sorted.length > taken.length) {
    context.data.files.push({
      name: 'the rest of the files',
      status: 'failed',
      detail: `more than ${context.limits.files.toLocaleString('en')} files, from number ${(context.limits.files + 1).toLocaleString('en')} on they are not read`,
    });
  }
  let done = 0;
  for (const source of taken) {
    if (source.size > context.limits.input) {
      context.data.files.push({
        name: safe(source.name, 300),
        status: looksLikeReport(source.name) ? 'failed' : 'skipped',
        detail: `${Math.floor(source.size / 1024 / 1024)} MiB is more than the limit of ${Math.floor(context.limits.input / 1024 / 1024)} MiB, not read`,
      });
    } else {
      try {
        await handle(context, source.name, await source.read(), 1, 'file', '');
      } catch (error) {
        fail(context, source.name, error);
      }
    }
    done += 1;
    progress(done, taken.length);
  }
  return context.data;
}
