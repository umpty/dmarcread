import {
  type Answer,
  blocking,
  decide,
  type Facts,
  type Group,
  period,
  type Result,
} from './analyze.ts';
import { toCsv } from './csv.ts';
import { type Child, h } from './dom.ts';
import { safe } from './safe.ts';

const firstRows = 200;

export type Choices = Map<string, Set<string>>;

type Cell = string | number | Node;

type Column = { readonly head: string; readonly numeric?: boolean };

const number = (value: number) => value.toLocaleString('en');

function dayText(day: number): string {
  return new Date(day * 86400 * 1000).toISOString().slice(0, 10);
}

function percent(part: number, whole: number): string {
  if (whole === 0) {
    return '0 %';
  }
  if (part === whole) {
    return '100 %';
  }
  const value = Math.floor((part / whole) * 1000) / 10;
  return `${part > 0 ? Math.max(0.1, Math.min(99.9, value)) : 0} %`;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function content(cell: Cell): Node {
  if (cell instanceof Node) {
    return cell;
  }
  const text = typeof cell === 'number' ? number(cell) : cell;
  return document.createTextNode(safe(text, 80));
}

function table(
  label: string,
  columns: readonly Column[],
  rows: readonly (readonly Cell[])[],
  total: number,
): HTMLElement {
  const body = h('tbody');
  const fill = (limit: number) => {
    body.replaceChildren();
    for (const row of rows.slice(0, limit)) {
      body.append(
        h(
          'tr',
          {},
          ...row.map((cell, index) => {
            const text = typeof cell === 'string' ? safe(cell, 300) : '';
            const attributes: Record<string, string> = columns[index]?.numeric
              ? { 'data-part': 'number' }
              : {};
            if (text.length > 80) {
              attributes['title'] = text;
            }
            return h('td', attributes, content(cell));
          }),
        ),
      );
    }
  };
  fill(firstRows);
  const more = h('button', { type: 'button', class: 'plain' }, `Show all ${number(rows.length)}`);
  more.addEventListener('click', () => {
    fill(rows.length);
    more.remove();
  });
  const csv = h('button', { type: 'button', class: 'plain' }, 'Save CSV');
  csv.addEventListener('click', () => {
    const head = columns.map((column) => column.head);
    const lines = rows.map((row) =>
      row.map((cell) => safe(cell instanceof Node ? (cell.textContent ?? '') : String(cell), 600)),
    );
    download(`${label.toLowerCase().replaceAll(' ', '-')}.csv`, toCsv([head, ...lines]));
  });
  return h(
    'div',
    { 'data-part': 'block' },
    h('div', { 'data-part': 'tools' }, rows.length > firstRows && more, csv),
    h(
      'div',
      { 'data-part': 'scroll', role: 'region', 'aria-label': label, tabindex: '0' },
      h(
        'table',
        {},
        h('caption', {}, total > rows.length ? `${number(rows.length)} of ${number(total)}` : ''),
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...columns.map((column) =>
              h(
                'th',
                { scope: 'col', ...(column.numeric ? { 'data-part': 'number' } : {}) },
                column.head,
              ),
            ),
          ),
        ),
        body,
      ),
    ),
  );
}

function section(title: string, ...children: readonly Child[]): HTMLElement {
  return h('details', { 'data-part': 'more' }, h('summary', {}, title), ...children);
}

function list(items: readonly string[]): HTMLElement | false {
  return items.length > 0 && h('ul', {}, ...items.map((item) => h('li', {}, safe(item, 300))));
}

function verdict(answer: Answer): HTMLElement {
  return h(
    'div',
    { 'data-part': 'verdict', 'data-state': answer.ready ? 'ready' : 'stopped', role: 'status' },
    h('p', { 'data-part': 'title' }, safe(answer.title, 400)),
    list(answer.reasons.map((reason) => reason)),
  );
}

function sendersTable(facts: Facts, ignored: Set<string>, change: () => void): HTMLElement {
  const stops = new Set(blocking(facts, ignored).map((group) => group.sender));
  const rows = facts.groups.map((group: Group) => {
    const box = h('input', {
      type: 'checkbox',
      'aria-label': `Not mine: ${safe(group.sender, 80)}`,
    });
    box.checked = ignored.has(group.sender);
    box.addEventListener('change', () => {
      if (box.checked) {
        ignored.add(group.sender);
      } else {
        ignored.delete(group.sender);
      }
      change();
    });
    return [
      group.sender,
      group.messages,
      percent(group.aligned, group.messages),
      group.days,
      stops.has(group.sender) ? 'stops it' : group.failing > 0 ? 'seen, not counted' : '',
      group.hint,
      group.failing > 0 ? box : '',
    ];
  });
  return table(
    'Senders',
    [
      { head: 'Sender' },
      { head: 'Messages', numeric: true },
      { head: 'Aligned', numeric: true },
      { head: 'Days', numeric: true },
      { head: 'Effect' },
      { head: 'Note' },
      { head: 'Not mine' },
    ],
    rows,
    rows.length,
  );
}

function policyText(facts: Facts): string {
  const parts = [
    `p=${facts.p || '-'}`,
    facts.sp && `sp=${facts.sp}`,
    facts.np && `np=${facts.np}`,
    facts.pct && `pct=${facts.pct}`,
    `adkim=${facts.adkim}`,
    `aspf=${facts.aspf}`,
    facts.testing && `t=${facts.testing}`,
  ];
  return parts.filter(Boolean).join(' ');
}

function domainSection(facts: Facts, result: Result, choices: Choices, now: number): HTMLElement {
  const ignored = choices.get(facts.domain) ?? new Set<string>();
  choices.set(facts.domain, ignored);
  const answer = decide(facts, now, result.failed, ignored);
  const redraw = () => {
    const label = document.activeElement?.getAttribute('aria-label');
    const next = domainSection(facts, result, choices, now);
    element.replaceWith(next);
    const box = [...next.querySelectorAll('input[aria-label]')].find(
      (candidate) => candidate.getAttribute('aria-label') === label,
    );
    if (box instanceof HTMLElement) {
      box.focus();
    }
  };
  const element = h(
    'section',
    { 'data-part': 'domain' },
    h('h2', {}, safe(facts.domain, 100)),
    h('p', { 'data-part': 'covered' }, safe(answer.covered, 300)),
    h('p', { 'data-part': 'policy' }, safe(policyText(facts), 200)),
    verdict(answer),
    sendersTable(facts, ignored, redraw),
    list(answer.notes),
    section(
      'Days',
      table(
        'Days',
        [
          { head: 'Day' },
          { head: 'Reports', numeric: true },
          { head: 'Messages', numeric: true },
          { head: 'Aligned', numeric: true },
          { head: 'Explained', numeric: true },
          { head: 'Failing', numeric: true },
        ],
        facts.dayRows.map((row) => [
          dayText(row.day),
          row.reports,
          row.messages,
          row.aligned,
          row.explained,
          row.failing,
        ]),
        facts.dayRows.length,
      ),
    ),
    section(
      'Addresses',
      table(
        'Addresses',
        [
          { head: 'Address' },
          { head: 'Messages', numeric: true },
          { head: 'Aligned', numeric: true },
          { head: 'Days', numeric: true },
          { head: 'Senders' },
        ],
        facts.addressRows.map((row) => [row.ip, row.messages, row.aligned, row.days, row.senders]),
        facts.addressesTotal,
      ),
    ),
    section(
      'Records',
      table(
        'Records',
        [
          { head: 'Day' },
          { head: 'Receiver' },
          { head: 'Address' },
          { head: 'Messages', numeric: true },
          { head: 'Disposition' },
          { head: 'DKIM' },
          { head: 'SPF' },
          { head: 'Reason' },
          { head: 'Header from' },
          { head: 'Envelope from' },
          { head: 'DKIM results' },
          { head: 'SPF results' },
        ],
        facts.lines.map((line) => [
          dayText(line.day),
          line.org,
          line.ip,
          line.count,
          line.disposition,
          line.dkim,
          line.spf,
          line.reasons,
          line.headerFrom,
          line.envelopeFrom,
          line.dkimAuth,
          line.spfAuth,
        ]),
        facts.linesTotal,
      ),
    ),
    section(
      'Reports',
      table(
        'Reports',
        [
          { head: 'Receiver' },
          { head: 'Contact' },
          { head: 'Report id' },
          { head: 'Period' },
          { head: 'Messages', numeric: true },
          { head: 'File' },
          { head: 'Sent by' },
          { head: 'Errors' },
        ],
        facts.reports.map((report) => [
          report.org,
          report.email,
          report.id,
          period(report.begin, report.end),
          report.messages,
          report.source,
          report.via,
          report.errors.join('; '),
        ]),
        facts.reports.length,
      ),
    ),
  );
  return element;
}

function filesSection(result: Result): HTMLElement {
  const order = { failed: 0, duplicate: 1, skipped: 2, read: 3 };
  const rows = [...result.files].sort((a, b) => order[a.status] - order[b.status]);
  const counts = `${number(result.read)} read, ${number(result.duplicates)} double, ${number(result.skipped)} left out, ${number(result.failed)} not read`;
  return h(
    'section',
    { 'data-part': 'files' },
    h('h2', {}, 'Files'),
    h('p', { 'data-part': result.failed > 0 ? 'failed' : 'covered' }, counts),
    table(
      'Files',
      [{ head: 'File' }, { head: 'Result' }, { head: 'Detail' }],
      rows.map((file) => [
        file.name,
        file.status === 'failed'
          ? 'not read'
          : file.status === 'duplicate'
            ? 'double'
            : file.status === 'skipped'
              ? 'left out'
              : 'read',
        file.detail,
      ]),
      rows.length,
    ),
  );
}

/** Shows what was found. Everything from the reports goes in as text. */
export function show(root: HTMLElement, result: Result, choices: Choices, now: number): void {
  const domains = result.domains.slice(0, 50);
  const hidden = result.domains.length - domains.length;
  root.replaceChildren(
    ...(result.domains.length === 0
      ? [h('p', { 'data-part': 'covered', role: 'status' }, 'No report was found')]
      : []),
    ...domains.map((facts) => domainSection(facts, result, choices, now)),
    ...(hidden > 0
      ? [h('p', { 'data-part': 'covered' }, `${number(hidden)} more domains are not shown`)]
      : []),
    filesSection(result),
  );
}
