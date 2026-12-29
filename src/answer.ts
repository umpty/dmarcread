import { type Facts, type Group, length, period, plural } from './analyze.ts';

function insideOf(domain: string, other: string): boolean {
  return other === domain || other.endsWith(`.${domain}`);
}

const needs = {
  days: 14,
  messages: 100,
  longDays: 60,
  longMessages: 30,
  receivers: 2,
  age: 14,
  gapDays: 3,
  bundle: 50,
};

export const rareMail = [
  'Mail that goes out once a month: invoices, payroll, statements',
  'Newsletters and campaigns',
  'Mail that goes out once a year: renewals, reminders, tax',
  'Programs of others that send as you: webshop, helpdesk, CRM',
];

const day = 86400;
const tolerance = 3600;

export type Choice = 'repaired' | 'tested' | 'notMine' | 'todo';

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
  readonly members: readonly Group[];
  readonly kind: 'passes' | 'refused';
  readonly refused: number;
  readonly inPeriod: number;
  readonly outside: number;
  readonly share: string;
  readonly text: string;
  readonly action: string;
  readonly stream: string;
  readonly dates: string;
  readonly proposed: string;
  readonly passed: number;
  readonly proof: 'proven' | 'mixed' | 'unseen';
  readonly mixed: string;
  readonly strong: string;
  readonly choice: Choice | undefined;
  readonly sure: boolean;
  readonly open: boolean;
};

export type Answer = {
  readonly state: 'evidence' | 'decide' | 'repair' | 'wait' | 'rare' | 'ready';
  readonly title: string;
  readonly line: string;
  readonly covered: string;
  readonly runs: string;
  readonly steps: readonly Step[];
  readonly senders: readonly SenderView[];
  readonly doubts: readonly Step[];
  readonly notes: readonly string[];
  readonly refused: number;
  readonly ticked: number;
};

function dayText(index: number): string {
  return new Date(index * day * 1000).toISOString().slice(0, 10);
}

function share(part: number, whole: number): string {
  if (whole === 0) {
    return '';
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

function streamOf(group: Group): string {
  const part = (label: string, list: readonly string[]) =>
    list.length > 0 ? [`${label} ${list.join(', ')}`] : [];
  return [
    ...part('From', group.fromDomains),
    ...part('signed by', group.signers),
    ...part('envelope', group.envelopes),
  ].join('; ');
}

function describe(group: Group, facts: Facts): { text: string; action: string } {
  const from = group.fromDomains.filter((item) => item !== facts.domain);
  const where = from.length > 0 ? ` In the From: ${from.join(', ')}.` : '';
  const strict =
    facts.adkim === 's' || facts.aspf === 's'
      ? ' Your record asks for an exact match (strict alignment).'
      : '';
  if (group.inside) {
    return {
      text: `The names match your domain and receivers still counted it as not aligned.${where}${strict}`,
      action: 'Check the From domain and the alignment setting (adkim, aspf) in your DMARC record.',
    };
  }
  if (group.ownFailed) {
    const name =
      group.identity === 'none' ? 'the program that sends from these addresses' : group.sender;
    return {
      text: `Your own signature is on this mail and failed${group.identity === 'spf' ? `, and SPF passes for ${group.sender}` : ''}.${where}`,
      action: `Is ${name} a service you use? If yes, it is your own service with a wrong key: check its DKIM record, the key and the selector, and send again. If no, it is a mailing list or a forwarder that changed the mail on the way: ask whoever runs it to keep your signature intact, or answer there from an address that does not need it. Mail that stays like this is refused under p=reject.`,
    };
  }
  if (group.identity === 'none') {
    const shown = group.addressList
      .slice(0, 4)
      .map((item) => item.ip)
      .join(', ');
    return {
      text: `Nothing passes for mail from ${shown}${group.addresses > 4 ? ` and ${group.addresses - 4} more addresses` : ''}.${where}`,
      action:
        'If one of these addresses is a server or program of yours, publish SPF or DKIM for it. If not, it is somebody else and will be refused, which is what you want.',
    };
  }
  const how =
    group.identity === 'dkim' ? `signed as ${group.sender}` : `passes SPF as ${group.sender}`;
  return {
    text: `Mail ${how}, not as ${facts.domain}.${where}`,
    action: `If it is your service, let it sign with ${facts.domain}. If it is a mailing list or forwarder, p=reject refuses it. If it is somebody else, refusing is what you want.`,
  };
}

function bundle(members: readonly Group[], label: string): Group {
  const sum = (pick: (group: Group) => number) =>
    members.reduce((total, group) => total + pick(group), 0);
  const union = (pick: (group: Group) => readonly string[]) => [...new Set(members.flatMap(pick))];
  return {
    sender: `${members.length} networks ${label}`,
    identity: 'none',
    messages: sum((group) => group.messages),
    aligned: 0,
    explained: sum((group) => group.explained),
    failing: sum((group) => group.failing),
    outside: sum((group) => group.outside),
    local: sum((group) => group.local),
    odd: 0,
    days: members.reduce((most, group) => Math.max(most, group.days), 0),
    failingDays: members.reduce((most, group) => Math.max(most, group.failingDays), 0),
    firstFailingDay: members.reduce(
      (least, group) => Math.min(least, group.firstFailingDay || Number.POSITIVE_INFINITY),
      Number.POSITIVE_INFINITY,
    ),
    lastFailingDay: members.reduce((most, group) => Math.max(most, group.lastFailingDay), 0),
    addresses: sum((group) => group.addresses),
    addressList: members.flatMap((group) => group.addressList),
    lastFailingEnd: members.reduce((most, group) => Math.max(most, group.lastFailingEnd), 0),
    passedFrom: 0,
    passedCount: 0,
    proof: 'unseen',
    otherCount: 0,
    otherSince: 0,
    failingDayList: [],
    fromDomains: union((group) => group.fromDomains).slice(0, 3),
    signers: [],
    envelopes: union((group) => group.envelopes).slice(0, 3),
    receivers: members.reduce((most, group) => Math.max(most, group.receivers), 0),
    alignedEver: false,
    ownFailed: false,
    addressAligned: false,
    inside: false,
  };
}

const noMembers: readonly Group[] = [];

const refusedOf = (group: Group) => group.failing + group.explained + group.outside;

/** The answer for one domain. `now` is in seconds and `unread` holds the names of the files that should hold reports and could not be read. */
export function decide(
  facts: Facts,
  now: number,
  unread: readonly string[],
  choices: Choices = newChoices(),
): Answer {
  const steps: Step[] = [];
  const longer =
    facts.droppedMode === 0 &&
    facts.window !== 0 &&
    facts.available > Math.ceil(facts.span / day) + 1;
  const runs = `The reports run from ${period(facts.begin, facts.end)}`;
  const covered = `${runs}: ${plural(facts.reports.length, 'report')} from ${plural(facts.receivers.length, 'receiver')} (${facts.receivers
    .slice(0, 5)
    .map((receiver) => receiver.org)
    .join(
      ', ',
    )}${facts.receivers.length > 5 ? ' and more' : ''}), ${plural(facts.messages, 'message')}`;
  const spanDays = Math.max(1, Math.round(facts.span / day));
  const passing = facts.aligned;
  const enough =
    passing >= needs.messages ||
    (facts.span >= needs.longDays * day && passing >= needs.longMessages);
  if (facts.span + tolerance < needs.days * day) {
    steps.push({
      text: `The reports cover ${length(facts.span)} and ${needs.days} days are the least`,
      action: longer
        ? 'Choose a longer period with the buttons under the answer.'
        : `Save the report mails of ${Math.max(1, Math.round(needs.days - facts.span / day))} more days into the folder and read it again.`,
    });
  }
  if (enough) {
    const allowed = Math.max(needs.gapDays * day, 2 * (facts.span / Math.max(1, facts.reportDays)));
    const long = facts.gaps.filter((gap) => gap.to - gap.from > allowed + tolerance);
    if (long.length > 0) {
      const worst = [...long].sort((a, b) => b.to - b.from - (a.to - a.from))[0];
      steps.push({
        text: `${plural(long.length, 'stretch')} of more than ${Math.round(allowed / day)} days without any report${worst === undefined ? '' : `, the longest ${length(worst.to - worst.from)} after ${period(worst.from - 1, worst.from)}`}`,
        action:
          'If your domain sent no mail then, nothing is missing: choose a period that starts after it. If reports are missing, add them to the folder.',
      });
    }
    const regular = facts.receivers.filter(
      (receiver) => receiver.reportDays * 2 >= facts.reportDays,
    ).length;
    if (regular < needs.receivers) {
      steps.push({
        text: `${plural(regular, 'receiver')} reported on at least half of the days with reports and ${needs.receivers} are needed`,
        action:
          'Reports of other receivers (Microsoft, Yahoo, small providers) come to the same mailbox: save those too.',
      });
    }
  } else {
    const rate = passing / spanDays;
    const shortWay = rate > 0 ? Math.ceil((needs.messages - passing) / rate) : 0;
    const longWay =
      rate > 0
        ? Math.ceil(Math.max((needs.longMessages - passing) / rate, needs.longDays - spanDays, 0))
        : 0;
    const days = Math.min(shortWay, longWay);
    steps.push({
      text:
        passing === 0
          ? 'Not one message of yours passes in these reports'
          : `Only ${plural(passing, 'message')} of yours pass in ${length(facts.span)}: too few to see every sender`,
      action:
        (longer ? 'Choose a longer period with the buttons under the answer. ' : '') +
        (passing > 0
          ? `More reports will not come faster: at this rate ${shortWay <= longWay ? `${needs.messages} messages are reached` : `${needs.longMessages} messages over ${needs.longDays} days are reached`} in about ${days} more days, until about ${dayText(Math.floor(facts.end / day) + days)}. `
          : '') +
        'Or send a test mail from each program you use now, use p=quarantine for a month, and read the reports of that month.',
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

  const refusing = facts.groups.filter((group) => refusedOf(group) > 0);
  const subdomainOwn = (group: Group) =>
    [...group.fromDomains, ...group.envelopes].some(
      (name) => name !== facts.domain && insideOf(facts.domain, name),
    );
  const burst = (group: Group) => group.failingDays <= 3 && refusedOf(group) >= 5;
  const candidates = refusing.filter(
    (group) =>
      group.identity === 'none' &&
      strongWhy(group) === '' &&
      !subdomainOwn(group) &&
      refusedOf(group) <= needs.bundle,
  );
  const steady = candidates.filter((group) => !burst(group));
  const bursts = candidates.filter(burst);
  const bundles = [
    ...(steady.length >= 3 ? [{ members: steady, label: 'that never pass' }] : []),
    ...(bursts.length >= 3 ? [{ members: bursts, label: 'with one short burst each' }] : []),
  ];
  const bundledAll = new Set(bundles.flatMap((item) => item.members));
  const rows: { group: Group; members: readonly Group[] }[] = [
    ...facts.groups
      .filter((group) => refusedOf(group) === 0 || !bundledAll.has(group))
      .map((group) => ({ group, members: noMembers })),
    ...bundles.map((item) => ({ group: bundle(item.members, item.label), members: item.members })),
  ];
  const senders: SenderView[] = rows.map(({ group, members }) => {
    const refused = refusedOf(group);
    const strong = strongWhy(group);
    const choice = choices.decided.get(group.sender);
    const sure = choices.sure.has(group.sender);
    const blank = {
      group,
      members,
      refused,
      inPeriod: group.failing + group.explained,
      outside: group.outside,
      share: '',
      text: '',
      action: '',
      stream: '',
      dates: '',
      proposed: '',
      passed: 0,
      proof: group.proof,
      mixed: '',
      strong,
      choice,
      sure,
    };
    if (refused === 0) {
      return { ...blank, kind: 'passes', open: false };
    }
    const words =
      members.length > 0
        ? {
            text: `Nothing passes for mail from these ${members.length} networks, and each sends little (at most ${needs.bundle} messages). One decision covers all ${group.addresses} addresses, listed below.`,
            action:
              'If one of these addresses is a server or program of yours, publish SPF or DKIM for it. If none of them is yours they are somebody else, and will be refused, which is what you want.',
          }
        : describe(group, facts);
    return {
      ...blank,
      ...words,
      kind: 'refused',
      share: share(group.failing + group.explained, group.messages),
      stream: streamOf(group),
      dates: `${dayText(group.firstFailingDay)} to ${dayText(Math.max(group.lastFailingDay, Math.floor((group.lastFailingEnd - 1) / day)))}`,
      proposed: group.passedFrom > 0 ? dayText(group.passedFrom) : '',
      passed: group.passedCount,
      mixed:
        group.proof === 'mixed' && members.length === 0
          ? `Other mail from here passes (${group.otherCount.toLocaleString('en')} messages since ${dayText(group.otherSince)}). These ${refused.toLocaleString('en')} messages did not: what were they? Days: ${group.failingDayList.map(dayText).join(', ')}.`
          : '',
      open: choice === undefined || (choice === 'notMine' && strong !== '' && !sure),
    };
  });
  const refusedViews = senders.filter((view) => view.kind === 'refused');
  const refusedIn = refusedViews.reduce((sum, view) => sum + view.inPeriod, 0);
  const outside = refusedViews.reduce((sum, view) => sum + view.outside, 0);
  const decidedViews = refusedViews.filter(
    (view) =>
      !view.open && view.choice !== 'todo' && !(view.choice === 'repaired' && view.proposed === ''),
  );
  const ticked = decidedViews.reduce((sum, view) => sum + view.inPeriod, 0);
  const open = refusedViews.filter((view) => view.open);
  const todo = refusedViews.filter((view) => view.choice === 'todo');
  const waiting = refusedViews.filter((view) => view.choice === 'repaired' && view.proposed === '');
  const rareLeft = rareMail.length - choices.rare.size;

  const doubts: Step[] = [];
  if (facts.conflicts.length > 0) {
    doubts.push({
      text: `${plural(facts.conflicts.length, 'report')} share${facts.conflicts.length === 1 ? 's' : ''} an id with another report and hold other contents, and each counts as a report of its own: ${facts.conflicts.slice(0, 3).join(', ')}`,
      action:
        'Open the files named. If one of them is a copy that is not from the receiver, remove it from the folder and read again.',
    });
  }
  if (facts.localMessages > 0) {
    doubts.push({
      text: `Receivers named a local policy for ${plural(facts.localMessages, 'message')}: that says only that they did not follow your policy, not that others will accept the mail`,
      action:
        'You cannot know what those receivers do under p=reject. Use p=quarantine for a month first and read the reports of that month.',
    });
  }
  const oddNames = facts.groups.filter((group) => group.odd > 0).map((group) => group.sender);
  if (facts.oddMessages > 0) {
    doubts.push({
      text: `For ${plural(facts.oddMessages, 'message')} a receiver says aligned while no signature or SPF result is for ${facts.domain}${oddNames.length > 0 ? `: ${oddNames.slice(0, 3).join(', ')}` : ''}`,
      action:
        'Do not rely on that pass. Look at the senders named, and make them sign with your domain.',
    });
  }
  if (facts.policyChanged) {
    doubts.push({
      text: 'The policy changed during the period, the newest is shown',
      action: 'Look up the record as it is published today and compare it with the line above.',
    });
  }
  if (facts.droppedMode > 0) {
    doubts.push({
      text: `${plural(facts.droppedMode, 'report')} state another alignment than most receivers, and do not count in the figure. Their failing senders stand in the list`,
      action: 'Look up your record: the alignment fields adkim and aspf say which one is right.',
    });
  }
  if (facts.longPeriods > 0) {
    doubts.push({
      text: `${plural(facts.longPeriods, 'report')} cover more than two days, so they do not count as time covered`,
      action: 'Ask the receiver for daily reports, or leave it out.',
    });
  }
  if (facts.emptyPeriods > 0) {
    doubts.push({
      text: `${plural(facts.emptyPeriods, 'report')} state a period of no length`,
      action: 'They add nothing to the time covered. Wait for the reports of other days.',
    });
  }
  if (facts.testing === 'y') {
    doubts.push({
      text: 'The record is in testing mode (t=y)',
      action: 'Receivers treat reject as quarantine until you remove t=y.',
    });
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
    title = `${already}Not enough evidence yet`;
  } else if (open.length > 0) {
    state = 'decide';
    title = `${already}${plural(open.length, 'sender')} with refused mail ${open.length === 1 ? 'needs' : 'need'} your decision`;
  } else if (todo.length > 0) {
    state = 'repair';
    title = `${already}${plural(todo.length, 'sender')} of yours would be refused: repair ${todo.length === 1 ? 'it' : 'them'} first`;
  } else if (waiting.length > 0) {
    state = 'wait';
    title = `${already}Wait for the next reports: no mail of ${plural(waiting.length, 'sender')} you marked as repaired has passed yet`;
  } else if (rareLeft > 0) {
    state = 'rare';
    title = `${already}One question left: mail that is sent rarely`;
  } else {
    state = 'ready';
    const repaired = decidedViews.filter((view) => view.choice === 'repaired').length;
    const tested = decidedViews.filter((view) => view.choice === 'tested').length;
    const notMine = decidedViews.filter((view) => view.choice === 'notMine').length;
    const pieces = [
      ...(repaired > 0
        ? [
            `the ${plural(repaired, 'sender')} you marked as repaired ${repaired === 1 ? 'is' : 'are'} repaired`,
          ]
        : []),
      ...(tested > 0
        ? [
            `the ${plural(tested, 'sender')} you say you tested ${tested === 1 ? 'is' : 'are'} repaired (your own statement)`,
          ]
        : []),
      ...(notMine > 0
        ? [`the ${plural(notMine, 'sender')} you ticked ${notMine === 1 ? 'is' : 'are'} not yours`]
        : []),
    ];
    title = `${already}Ready for p=reject${pieces.length > 0 ? `, if ${pieces.join(' and ')}` : ', as far as these reports show'}${doubts.length > 0 ? `, with ${plural(doubts.length, 'doubt')}` : ''}`;
  }
  const line = `${refusedIn.toLocaleString('en')} of ${facts.messages.toLocaleString('en')} messages in these reports would be refused${ticked > 0 ? `, ${ticked.toLocaleString('en')} of them from senders you decided about` : ''}${outside > 0 ? `, and ${outside.toLocaleString('en')} more outside this period` : ''}`;
  return {
    state,
    title,
    line,
    covered,
    runs,
    steps,
    senders,
    doubts,
    notes,
    refused: refusedIn,
    ticked,
  };
}
