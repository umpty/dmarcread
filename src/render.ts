import { type Facts, period, type Result } from './analyze.ts';
import {
  type Answer,
  type Choice,
  type Choices,
  decide,
  newChoices,
  rareMail,
  type SenderView,
} from './answer.ts';
import { toCsv } from './csv.ts';
import { type Child, h } from './dom.ts';
import { safe } from './safe.ts';

const firstRows = 200;

export type State = { days: number; readonly choices: Map<string, Choices> };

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
  return items.length > 0 && h('ul', {}, ...items.map((item) => h('li', {}, safe(item, 600))));
}

function say(text: string, limit = 600): string {
  return safe(text, limit);
}

function senderRow(view: SenderView, choices: Choices, redraw: () => void): HTMLElement {
  const { group } = view;
  const name = say(group.sender, 100);
  const head = h(
    'p',
    { 'data-part': 'sender' },
    h('strong', {}, name),
    h(
      'span',
      { 'data-part': 'figures' },
      view.kind === 'passes'
        ? `${number(group.messages)} messages, passes`
        : `${number(group.messages)} messages, ${number(view.refused)} would be refused (${view.share})`,
    ),
  );
  if (view.kind === 'passes') {
    return h('li', { 'data-kind': 'passes' }, head);
  }
  const decide = (choice: Choice | undefined) => {
    if (choice === undefined) {
      choices.decided.delete(group.sender);
    } else {
      choices.decided.set(group.sender, choice);
    }
    choices.sure.delete(group.sender);
    redraw();
  };
  const pick = (choice: Choice, label: string) => {
    const radio = h('input', {
      type: 'radio',
      name: `owner-${say(group.sender, 100)}`,
      'aria-label': `${label}: ${name}`,
    });
    radio.checked = view.choice === choice;
    radio.addEventListener('change', () => decide(choice));
    return h('label', {}, radio, ` ${label}`);
  };
  const sure = h('input', { type: 'checkbox', 'aria-label': `I am sure it is not mine: ${name}` });
  sure.checked = view.sure;
  sure.addEventListener('change', () => {
    if (sure.checked) {
      choices.sure.add(group.sender);
    } else {
      choices.sure.delete(group.sender);
    }
    redraw();
  });
  return h(
    'li',
    { 'data-kind': view.kind },
    head,
    h('p', { 'data-part': 'text' }, say(view.text)),
    view.action !== '' && h('p', { 'data-part': 'action' }, say(view.action)),
    view.kind === 'refused' &&
      h(
        'div',
        { 'data-part': 'choice', role: 'group', 'aria-label': `Is ${name} yours?` },
        h('p', {}, `Is ${name} yours? (${number(view.refused)} messages)`),
        h('div', { 'data-part': 'keys' }, pick('mine', 'Mine'), pick('notMine', 'Not mine')),
        view.choice === 'notMine' &&
          view.strong !== '' &&
          h(
            'label',
            { 'data-part': 'ask' },
            sure,
            ` Ask again: ${say(view.strong)}. I am sure it is not mine`,
          ),
      ),
  );
}

function verdict(answer: Answer): HTMLElement {
  return h(
    'div',
    { 'data-part': 'verdict', 'data-state': answer.state, role: 'status' },
    h(
      'p',
      { 'data-part': 'line' },
      h('span', { 'data-part': 'count' }, say(answer.line.split(' ')[0] ?? '')),
      say(answer.line.slice((answer.line.split(' ')[0] ?? '').length)),
    ),
    h('p', { 'data-part': 'title' }, say(answer.title, 400)),
    answer.steps.length > 0 &&
      h(
        'ol',
        { 'data-part': 'steps' },
        ...answer.steps.map((step) =>
          h('li', {}, h('span', {}, say(step.text)), ' ', h('strong', {}, say(step.action))),
        ),
      ),
  );
}

function rareList(choices: Choices, redraw: () => void, answer: Answer): HTMLElement {
  return h(
    'div',
    { 'data-part': 'rare', role: 'group', 'aria-label': 'Mail that is sent rarely' },
    h('p', { 'data-part': 'heading' }, 'Mail that is sent rarely'),
    h(
      'p',
      {},
      `${say(answer.covered)}. Tick each kind that is in the senders above or that you do not send.`,
    ),
    ...rareMail.map((label, index) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = choices.rare.has(index);
      box.addEventListener('change', () => {
        if (box.checked) {
          choices.rare.add(index);
        } else {
          choices.rare.delete(index);
        }
        redraw();
      });
      return h('label', {}, box, ` ${label}`);
    }),
  );
}

function periodButtons(state: State, views: readonly Result[], redraw: () => void): HTMLElement {
  return h(
    'div',
    { 'data-part': 'period', role: 'group', 'aria-label': 'Period' },
    ...[...views]
      .sort((a, b) => (a.days || 9999) - (b.days || 9999))
      .map((view) => {
        const button = h(
          'button',
          { type: 'button', class: 'plain', 'aria-pressed': String(view.days === state.days) },
          view.days === 0 ? 'All reports' : `Last ${view.days} days`,
        );
        button.addEventListener('click', () => {
          state.days = view.days;
          redraw();
        });
        return button;
      }),
  );
}

function sendersTable(answer: Answer): HTMLElement {
  return table(
    'Senders',
    [
      { head: 'Sender' },
      { head: 'Messages', numeric: true },
      { head: 'Refused', numeric: true },
      { head: 'Aligned', numeric: true },
      { head: 'Days', numeric: true },
      { head: 'Note' },
    ],
    answer.senders.map((view) => [
      view.group.sender,
      view.group.messages,
      view.refused,
      percent(view.group.aligned, view.group.messages),
      view.group.days,
      view.text,
    ]),
    answer.senders.length,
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

function domainSection(
  facts: Facts,
  views: readonly Result[],
  state: State,
  now: number,
  redrawAll: () => void,
): HTMLElement {
  const result = views.find((view) => view.days === state.days) ?? views[0];
  const choices = state.choices.get(facts.domain) ?? newChoices();
  state.choices.set(facts.domain, choices);
  const unread = (result?.files ?? [])
    .filter((file) => file.status === 'failed')
    .map((file) => file.name);
  const answer = decide(facts, now, unread, choices);
  const redraw = () => {
    const label = document.activeElement?.getAttribute('aria-label');
    const next = domainSection(facts, views, state, now, redrawAll);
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
    verdict(answer),
    h('p', { 'data-part': 'covered' }, say(answer.covered)),
    periodButtons(state, views, redrawAll),
    h('p', { 'data-part': 'policy' }, safe(policyText(facts), 200)),
    h(
      'ul',
      { 'data-part': 'senders' },
      ...answer.senders.map((view) => senderRow(view, choices, redraw)),
    ),
    rareList(choices, redraw, answer),
    answer.doubts.length > 0 &&
      h(
        'div',
        { 'data-part': 'doubts' },
        h('p', { 'data-part': 'heading' }, 'Doubts'),
        list(answer.doubts),
      ),
    section('What these reports cannot show', list(answer.notes)),
    section('Senders as a table', sendersTable(answer)),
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
  const wrapper = h(
    'details',
    { 'data-part': 'files', ...(result.failed > 0 ? { open: '' } : {}) },
    h('summary', { 'data-part': result.failed > 0 ? 'failed' : 'covered' }, `Files: ${counts}`),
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
  return wrapper;
}

/** Shows what was found. Everything from the reports goes in as text. */
export function show(root: HTMLElement, views: readonly Result[], state: State, now: number): void {
  const result = views.find((view) => view.days === state.days) ?? views[0];
  if (result === undefined) {
    return;
  }
  state.days = result.days;
  const redraw = () => show(root, views, state, now);
  const domains = result.domains.slice(0, 50);
  const hidden = result.domains.length - domains.length;
  root.replaceChildren(
    ...(result.domains.length === 0
      ? [h('p', { 'data-part': 'covered', role: 'status' }, 'No report was found')]
      : []),
    ...domains.map((facts) => domainSection(facts, views, state, now, redraw)),
    ...(hidden > 0
      ? [h('p', { 'data-part': 'covered' }, `${number(hidden)} more domains are not shown`)]
      : []),
    filesSection(result),
  );
}
