import { type Facts, type Group, length, period, plural } from './analyze.ts';

const needs = {
  days: 14,
  messages: 100,
  longDays: 60,
  longMessages: 30,
  receivers: 2,
  age: 14,
  gapDays: 3,
};

export const rareMail = [
  'Mail that goes out once a month: invoices, payroll, statements',
  'Newsletters and campaigns',
  'Mail that goes out once a year: renewals, reminders, tax',
  'Programs of others that send as you: webshop, helpdesk, CRM',
];

const day = 86400;
const cleanDays = 14;
const tolerance = 3600;

export type Choice = 'mine' | 'notMine';

export type Choices = {
  readonly decided: Map<string, Choice>;
  readonly sure: Set<string>;
  readonly rare: Set<number>;
};

export function newChoices(): Choices {
  return { decided: new Map(), sure: new Set(), rare: new Set() };
}

type Step = { readonly text: string; readonly action: string };

export type SenderView = {
  readonly group: Group;
  readonly kind: 'passes' | 'repaired' | 'refused';
  readonly refused: number;
  readonly share: string;
  readonly text: string;
  readonly action: string;
  readonly strong: string;
  readonly choice: Choice | undefined;
  readonly sure: boolean;
  readonly open: boolean;
};

export type Answer = {
  readonly state: 'evidence' | 'decide' | 'repair' | 'rare' | 'ready';
  readonly title: string;
  readonly line: string;
  readonly covered: string;
  readonly steps: readonly Step[];
  readonly senders: readonly SenderView[];
  readonly doubts: readonly string[];
  readonly notes: readonly string[];
  readonly refused: number;
  readonly ticked: number;
};

function dayText(index: number): string {
  return new Date(index * day * 1000).toISOString().slice(0, 10);
}

function share(part: number, whole: number): string {
  if (whole === 0) {
    return '0 %';
  }
  const value = Math.round((part / whole) * 1000) / 10;
  return `${part === whole ? 100 : Math.min(99.9, Math.max(0.1, value))} %`;
}

function strongWhy(group: Group): string {
  if (group.inside) {
    return 'it is under your own domain';
  }
  if (group.alignedEver) {
    return 'some of its mail passes';
  }
  if (group.addressAligned) {
    return 'the same address also sends mail that passes';
  }
  if (group.ownFailed) {
    return 'a signature with your domain is on it and failed';
  }
  return '';
}

function describe(group: Group, facts: Facts): { text: string; action: string } {
  const from = group.fromDomains.length > 0 ? ` In the From: ${group.fromDomains.join(', ')}.` : '';
  const strict =
    facts.adkim === 's' || facts.aspf === 's'
      ? ' Your record asks for an exact match (strict alignment).'
      : '';
  if (group.inside) {
    return {
      text: `The names match your domain and receivers still counted it as not aligned.${from}${strict}`,
      action: 'Check the From domain and the alignment setting (adkim, aspf) in your DMARC record.',
    };
  }
  if (group.identity === 'none') {
    return {
      text: `Nothing passes for mail from ${group.topAddresses.join(', ')}${group.addresses > group.topAddresses.length ? ` and ${group.addresses - group.topAddresses.length} more addresses` : ''}.${from}`,
      action:
        'If one of these addresses is a server or program of yours, publish SPF or DKIM for it. If not, it is somebody else and will be refused, which is what you want.',
    };
  }
  if (group.ownFailed && group.identity === 'spf') {
    return {
      text: `Probably a mailing list or forwarder: your own signature is on the mail and failed, and SPF passes for ${group.sender}.${from}`,
      action:
        'Under p=reject such mail is refused, and you cannot repair it. Decide whether you can live with that.',
    };
  }
  const how =
    group.identity === 'dkim' ? `signed as ${group.sender}` : `passes SPF as ${group.sender}`;
  return {
    text: `Mail ${how}, not as ${facts.domain}.${from}`,
    action: `If it is your service, let it sign with ${facts.domain}. If it is a mailing list or forwarder, p=reject refuses it. If it is somebody else, refusing is what you want.`,
  };
}

/** The answer for one domain. `now` is in seconds and `unread` holds the names of the files that should hold reports and could not be read. */
export function decide(
  facts: Facts,
  now: number,
  unread: readonly string[],
  choices: Choices = newChoices(),
): Answer {
  const steps: Step[] = [];
  const endDay = Math.floor((facts.end - 1) / day);
  const longer = facts.droppedMode === 0 && facts.available > Math.ceil(facts.span / day) + 1;
  const covered = `The reports run from ${period(facts.begin, facts.end)}: ${plural(facts.reports.length, 'report')} from ${plural(facts.receivers.length, 'receiver')} (${facts.receivers
    .slice(0, 5)
    .map((receiver) => receiver.org)
    .join(
      ', ',
    )}${facts.receivers.length > 5 ? ' and more' : ''}), ${plural(facts.messages, 'message')}`;
  if (facts.span + 3600 < needs.days * day) {
    steps.push({
      text: `The reports cover ${length(facts.span)} and ${needs.days} days are the least`,
      action: longer
        ? 'Choose a longer period above.'
        : facts.droppedMode > 0
          ? `Alignment changed on ${dayText(Math.floor(facts.modeSince / day))}: save the reports until 14 days have passed since then, and read the folder again.`
          : `Save the report mails of ${Math.max(1, Math.round(needs.days - facts.span / day))} more days into the folder and read it again.`,
    });
  }
  const long = facts.gaps.filter((gap) => gap.to - gap.from > needs.gapDays * day + tolerance);
  const gapTotal = facts.gaps.reduce((sum, gap) => sum + gap.to - gap.from, 0);
  if (long.length > 0 || (facts.span > 0 && gapTotal * 4 > facts.span)) {
    const worst = [...facts.gaps].sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    steps.push({
      text: `${plural(facts.gaps.length, 'gap')} without any report${worst === undefined ? '' : `, the longest ${length(worst.to - worst.from)} after ${period(worst.from - 1, worst.from)}`}`,
      action:
        'Add the reports of those days to the folder, or choose a period that starts after the gap.',
    });
  }
  const enough =
    facts.messages >= needs.messages ||
    (facts.span >= needs.longDays * day && facts.messages >= needs.longMessages);
  if (!enough) {
    steps.push({
      text: `Only ${plural(facts.messages, 'message')} in ${length(facts.span)}: too few to see every sender`,
      action: longer
        ? 'Choose a longer period above.'
        : 'Save more weeks of reports. If everything in them passes, send yourself a mail from each program you use, and start with p=quarantine.',
    });
  }
  const regular = facts.receivers.filter((receiver) => receiver.covered * 2 >= facts.span).length;
  if (regular < needs.receivers) {
    steps.push({
      text: `${plural(regular, 'receiver')} reported on at least half of the period and ${needs.receivers} are needed`,
      action:
        'Reports of other receivers (Microsoft, Yahoo, small providers) come to the same mailbox: save those too.',
    });
  }
  if (unread.length > 0) {
    steps.push({
      text: `${plural(unread.length, 'file')} that should hold reports could not be read: ${unread.slice(0, 3).join(', ')}${unread.length > 3 ? ' and more' : ''}`,
      action: 'Open the list of files below, then repair or remove them. Save mails as .eml.',
    });
  }
  if (now - facts.end > needs.age * day) {
    steps.push({
      text: `The newest report ends ${Math.floor((now - facts.end) / day)} days ago`,
      action: 'Save the reports of the last days into the folder.',
    });
  }

  const senders: SenderView[] = facts.groups.map((group) => {
    const refused = group.failing + group.explained;
    const strong = strongWhy(group);
    const choice = choices.decided.get(group.sender);
    const sure = choices.sure.has(group.sender);
    if (refused === 0) {
      return {
        group,
        kind: 'passes',
        refused,
        share: '',
        text: '',
        action: '',
        strong,
        choice,
        sure,
        open: false,
      };
    }
    const clean = endDay - group.lastFailingDay;
    if ((group.alignedEver || group.fixed) && clean >= cleanDays) {
      return {
        group,
        kind: 'repaired',
        refused,
        share: share(refused, group.messages),
        text: `Last failed on ${dayText(group.lastFailingDay)}, ${clean} days clean since.`,
        action: '',
        strong,
        choice,
        sure,
        open: false,
      };
    }
    const words = describe(group, facts);
    return {
      group,
      kind: 'refused',
      refused,
      share: share(refused, group.messages),
      ...words,
      strong,
      choice,
      sure,
      open: choice === undefined || (choice === 'notMine' && strong !== '' && !sure),
    };
  });
  const refusedViews = senders.filter((view) => view.kind !== 'passes');
  const refused = refusedViews.reduce((sum, view) => sum + view.refused, 0);
  const tickedViews = refusedViews.filter((view) => view.choice === 'notMine' && !view.open);
  const ticked = tickedViews.reduce((sum, view) => sum + view.refused, 0);
  const open = senders.filter((view) => view.kind === 'refused' && view.open);
  const mine = senders.filter((view) => view.kind === 'refused' && view.choice === 'mine');
  const rareLeft = rareMail.length - choices.rare.size;

  const doubts: string[] = [];
  if (facts.conflicts.length > 0) {
    doubts.push(
      `${plural(facts.conflicts.length, 'report')} share${facts.conflicts.length === 1 ? 's' : ''} an id with another report and hold other contents, and each counts as a report of its own: ${facts.conflicts.slice(0, 3).join(', ')}`,
    );
  }
  if (facts.localMessages > 0) {
    doubts.push(
      `Receivers named a local policy for ${plural(facts.localMessages, 'message')}: that says only that they did not follow your policy, not that others will accept the mail`,
    );
  }
  if (facts.oddMessages > 0) {
    doubts.push(
      `For ${plural(facts.oddMessages, 'message')} a receiver says aligned while no signature or SPF result is for ${facts.domain}`,
    );
  }
  if (facts.policyChanged) {
    doubts.push('The policy changed during the period, the newest is shown');
  }
  if (facts.droppedMode > 0) {
    doubts.push(
      `Alignment changed on ${dayText(Math.floor(facts.modeSince / day))}: ${plural(facts.droppedMode, 'report')} under the old setting are left out`,
    );
  }
  if (facts.droppedOld > 0) {
    doubts.push(`${plural(facts.droppedOld, 'older report')} are outside the chosen period`);
  }
  if (facts.longPeriods > 0) {
    doubts.push(
      `${plural(facts.longPeriods, 'report')} cover more than two days, so they do not count as time covered`,
    );
  }
  if (facts.emptyPeriods > 0) {
    doubts.push(`${plural(facts.emptyPeriods, 'report')} state a period of no length`);
  }
  if (facts.testing === 'y') {
    doubts.push('The record is in testing mode (t=y)');
  }

  const notes: string[] = [];
  if (facts.p === 'reject' && facts.pct !== '' && Number(facts.pct) < 100) {
    notes.push(`p=reject is set for ${facts.pct} % of mail only`);
  }
  if (facts.sp === '' && facts.p !== 'none') {
    notes.push('There is no sp in the record, so the policy covers every subdomain too');
  } else if (facts.sp !== '' && facts.sp !== facts.p) {
    notes.push(`sp=${facts.sp}: subdomains follow that and not p=${facts.p}`);
  }
  notes.push(
    'Not in these reports: receivers that send none, and mail that is sent less often than the period',
  );
  notes.push('A report is what a receiver says, and anybody can send one');

  const already = facts.p === 'reject' ? 'p=reject is already set. ' : '';
  let state: Answer['state'];
  let title: string;
  if (steps.length > 0) {
    state = 'evidence';
    title = `${already}Not enough evidence yet: ${steps[0]?.text ?? ''}`;
  } else if (open.length > 0) {
    state = 'decide';
    title = `${already}${plural(open.length, 'sender')} with refused mail ${open.length === 1 ? 'needs' : 'need'} your decision: yours or not`;
  } else if (mine.length > 0) {
    state = 'repair';
    title = `${already}${plural(mine.length, 'sender')} of yours would be refused: repair ${mine.length === 1 ? 'it' : 'them'} first`;
  } else if (rareLeft > 0) {
    state = 'rare';
    title = `${already}One question left: mail that is sent rarely`;
  } else {
    state = 'ready';
    const qualifier =
      tickedViews.length > 0
        ? `, if the ${plural(tickedViews.length, 'sender')} you ticked ${tickedViews.length === 1 ? 'is' : 'are'} not yours`
        : ', as far as these reports show';
    title = `${already}Ready for p=reject${qualifier}${doubts.length > 0 ? `, with ${plural(doubts.length, 'doubt')}` : ''}`;
  }
  const line = `${refused.toLocaleString('en')} of ${facts.messages.toLocaleString('en')} messages in these reports would be refused${ticked > 0 ? `, ${ticked.toLocaleString('en')} of them from senders you ticked as not yours` : ''}`;
  return { state, title, line, covered, steps, senders, doubts, notes, refused, ticked };
}
