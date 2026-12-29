import { Refused } from './refuse.ts';
import { walk } from './xml.ts';

type Auth = {
  readonly domain: string;
  readonly detail: string;
  readonly result: string;
};

type Row = {
  readonly ip: string;
  readonly count: number;
  readonly disposition: string;
  readonly dkim: string;
  readonly spf: string;
  readonly reasons: readonly string[];
  readonly headerFrom: string;
  readonly envelopeFrom: string;
  readonly dkimResults: readonly Auth[];
  readonly spfResults: readonly Auth[];
};

type Policy = {
  readonly domain: string;
  readonly p: string;
  readonly sp: string;
  readonly np: string;
  readonly pct: string;
  readonly adkim: string;
  readonly aspf: string;
  readonly testing: string;
};

export type Report = {
  readonly org: string;
  readonly email: string;
  readonly id: string;
  readonly begin: number;
  readonly end: number;
  readonly errors: readonly string[];
  readonly policy: Policy;
  readonly rows: readonly Row[];
};

export type ReportLimits = {
  readonly rows: number;
};

const valueLimit = 512;
const countLimit = 1_000_000_000;

type Draft = {
  ip: string;
  count: string;
  disposition: string;
  dkim: string;
  spf: string;
  reasons: string[];
  headerFrom: string;
  envelopeFrom: string;
  dkimResults: Auth[];
  spfResults: Auth[];
};

function blank(): Draft {
  return {
    ip: '',
    count: '',
    disposition: '',
    dkim: '',
    spf: '',
    reasons: [],
    headerFrom: '',
    envelopeFrom: '',
    dkimResults: [],
    spfResults: [],
  };
}

function lower(text: string): string {
  return text.trim().toLowerCase();
}

function name(text: string): string {
  return lower(text).replace(/\.$/, '');
}

function seconds(label: string, text: string): number {
  if (!/^\d{1,12}$/.test(text)) {
    throw new Refused(`the ${label} of the period is not a number of seconds`);
  }
  return Number(text);
}

type Meta = {
  org: string;
  email: string;
  id: string;
  begin: string;
  end: string;
  errors: string[];
  policy: Record<string, string>;
};

function finish(meta: Meta, rows: Row[]): Report {
  const begin = seconds('start', meta.begin);
  const end = seconds('end', meta.end);
  if (end < begin) {
    throw new Refused('the period ends before it starts');
  }
  if (end - begin > 366 * 86400) {
    throw new Refused('the period is longer than a year');
  }
  const domain = name(meta.policy['domain'] ?? '');
  if (domain === '') {
    throw new Refused('the report names no domain');
  }
  const get = (key: string, otherwise = '') => lower(meta.policy[key] ?? otherwise);
  const policy: Policy = {
    domain,
    p: get('p'),
    sp: get('sp'),
    np: get('np'),
    pct: get('pct'),
    adkim: get('adkim', 'r'),
    aspf: get('aspf', 'r'),
    testing: get('testing') || get('t'),
  };
  return {
    org: meta.org.trim(),
    email: meta.email.trim(),
    id: meta.id.trim(),
    begin,
    end,
    errors: meta.errors,
    policy,
    rows,
  };
}

function row(draft: Draft, number: number): Row {
  if (!/^\d{1,10}$/.test(draft.count.trim()) || Number(draft.count.trim()) > countLimit) {
    throw new Refused(`row ${number} has a count that is not a whole number up to one billion`);
  }
  const dkim = lower(draft.dkim);
  const spf = lower(draft.spf);
  if (dkim === '' && spf === '') {
    throw new Refused(`row ${number} does not say whether DKIM or SPF aligned`);
  }
  return {
    ip: draft.ip.trim(),
    count: Number(draft.count.trim()),
    disposition: lower(draft.disposition),
    dkim,
    spf,
    reasons: draft.reasons,
    headerFrom: name(draft.headerFrom),
    envelopeFrom: name(draft.envelopeFrom),
    dkimResults: draft.dkimResults,
    spfResults: draft.spfResults,
  };
}

/** Reads an aggregate report of RFC 7489 or RFC 9990 and refuses what it cannot read completely. */
export function parseReport(text: string, limits: ReportLimits): Report {
  const meta: Meta = { org: '', email: '', id: '', begin: '', end: '', errors: [], policy: {} };
  const rows: Row[] = [];
  const keys: string[] = [];
  let draft = blank();
  let dkimItem: { domain: string; detail: string; result: string } = {
    domain: '',
    detail: '',
    result: '',
  };
  let spfItem = { domain: '', detail: '', result: '' };
  let reason = { type: '', comment: '' };
  let buffer = '';

  walk(text, {
    open(tag, depth) {
      keys[depth] = depth <= 1 ? tag : `${keys[depth - 1]}/${tag}`;
      buffer = '';
      if (depth === 0) {
        if (tag !== 'feedback') {
          throw new Refused(
            `the root element is ${tag.slice(0, 40)}, not an aggregate report`,
            false,
          );
        }
        return;
      }
      const key = keys[depth] ?? '';
      if (key === 'record') {
        draft = blank();
      } else if (key === 'record/auth_results/dkim') {
        dkimItem = { domain: '', detail: '', result: '' };
      } else if (key === 'record/auth_results/spf') {
        spfItem = { domain: '', detail: '', result: '' };
      } else if (key === 'record/row/policy_evaluated/reason') {
        reason = { type: '', comment: '' };
      }
    },
    text(more) {
      if (buffer.length < valueLimit) {
        buffer += more.slice(0, valueLimit - buffer.length);
      }
    },
    close(_tag, depth) {
      const key = keys[depth] ?? '';
      const value = buffer.trim();
      buffer = '';
      switch (key) {
        case 'report_metadata/org_name':
          meta.org = value;
          break;
        case 'report_metadata/email':
          meta.email = value;
          break;
        case 'report_metadata/report_id':
          meta.id = value;
          break;
        case 'report_metadata/date_range/begin':
          meta.begin = value;
          break;
        case 'report_metadata/date_range/end':
          meta.end = value;
          break;
        case 'report_metadata/error':
          if (meta.errors.length < 10) {
            meta.errors.push(value);
          }
          break;
        case 'record/row/source_ip':
          draft.ip = value;
          break;
        case 'record/row/count':
          draft.count = value;
          break;
        case 'record/row/policy_evaluated/disposition':
          draft.disposition = value;
          break;
        case 'record/row/policy_evaluated/dkim':
          draft.dkim = value;
          break;
        case 'record/row/policy_evaluated/spf':
          draft.spf = value;
          break;
        case 'record/row/policy_evaluated/reason/type':
          reason.type = value;
          break;
        case 'record/row/policy_evaluated/reason/comment':
          reason.comment = value;
          break;
        case 'record/row/policy_evaluated/reason':
          if (reason.type !== '' || reason.comment !== '') {
            draft.reasons.push(lower(reason.type) || 'other');
          }
          break;
        case 'record/identifiers/header_from':
          draft.headerFrom = value;
          break;
        case 'record/identifiers/envelope_from':
          draft.envelopeFrom = value;
          break;
        case 'record/auth_results/dkim/domain':
          dkimItem.domain = name(value);
          break;
        case 'record/auth_results/dkim/selector':
          dkimItem.detail = value;
          break;
        case 'record/auth_results/dkim/result':
          dkimItem.result = lower(value);
          break;
        case 'record/auth_results/dkim':
          draft.dkimResults.push(dkimItem);
          break;
        case 'record/auth_results/spf/domain':
          spfItem.domain = name(value);
          break;
        case 'record/auth_results/spf/scope':
          spfItem.detail = lower(value);
          break;
        case 'record/auth_results/spf/result':
          spfItem.result = lower(value);
          break;
        case 'record/auth_results/spf':
          draft.spfResults.push(spfItem);
          break;
        case 'record':
          if (rows.length >= limits.rows) {
            throw new Refused(`more than ${limits.rows.toLocaleString('en')} rows in one report`);
          }
          rows.push(row(draft, rows.length + 1));
          break;
        default:
          if (key.startsWith('policy_published/') && depth === 2) {
            meta.policy[key.slice('policy_published/'.length)] = value;
          }
      }
    },
  });
  return finish(meta, rows);
}
