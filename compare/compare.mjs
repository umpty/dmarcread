import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze } from '../src/analyze.ts';
import { ingest } from '../src/ingest.ts';
import { scenario, source } from '../test/support/generate.ts';

const name = 'umpty-dmarcread-compare';
const image = 'python:3.12-slim';

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function csv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at];
    if (quoted) {
      if (character === '"' && text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (character !== '\r') {
      cell += character;
    }
  }
  return rows.filter((line) => line.length > 1);
}

const styles = ['plain', 'rfc9990', 'padded'];
const from = Date.UTC(2026, 10, 1) / 1000;
const work = mkdtempSync(join(tmpdir(), 'umpty-dmarcread-compare-'));
const sets = [];
try {
  mkdirSync(join(work, 'in'));
  for (const style of styles) {
    const { files } = await scenario({
      days: 5,
      provider: true,
      from,
      spec: { style },
      receivers: [`${style}-a.test`, `${style}-b.test`],
    });
    sets.push(...files.map((file) => ({ ...file, name: `${style}-${file.name}` })));
  }
  for (const file of sets) {
    writeFileSync(join(work, 'in', file.name), file.data);
  }
  const ours = analyze(await ingest(sets.map((file) => source(file.name, file.data))));
  docker('rm', '-f', name);
  docker(
    'create',
    '--name',
    name,
    '--cpus',
    '1',
    '--memory',
    '1g',
    '--pids-limit',
    '200',
    image,
    'sh',
    '-c',
    'pip install -q parsedmarc==11.3.0 > /dev/null 2>&1 && parsedmarc -o /out /in/*.xml.gz > /dev/null 2>&1; ls /out',
  );
  docker('cp', join(work, 'in'), `${name}:/in`);
  const listed = docker('start', '-a', name);
  if (!listed.includes('aggregate.csv')) {
    throw new Error('parsedmarc made no aggregate.csv');
  }
  docker('cp', `${name}:/out/aggregate.csv`, join(work, 'aggregate.csv'));
  const rows = csv(readFileSync(join(work, 'aggregate.csv'), 'utf8'));
  const head = rows[0] ?? [];
  const column = (label) => head.indexOf(label);
  const theirs = new Map();
  for (const row of rows.slice(1)) {
    const ip = row[column('source_ip_address')];
    const entry = theirs.get(ip) ?? { messages: 0, aligned: 0 };
    entry.messages += Number(row[column('count')]);
    entry.aligned += row[column('dmarc_aligned')] === 'True' ? Number(row[column('count')]) : 0;
    theirs.set(ip, entry);
  }
  const mine = new Map();
  for (const domain of ours.domains) {
    for (const row of domain.addressRows) {
      mine.set(row.ip, { messages: row.messages, aligned: row.aligned });
    }
  }
  let different = 0;
  for (const ip of new Set([...mine.keys(), ...theirs.keys()])) {
    const a = mine.get(ip);
    const b = theirs.get(ip);
    if (a?.messages !== b?.messages || a?.aligned !== b?.aligned) {
      different += 1;
      console.log('DIFFERENT', ip, JSON.stringify(a), JSON.stringify(b));
    }
  }
  const sum = (map, key) => [...map.values()].reduce((total, entry) => total + entry[key], 0);
  console.log(
    `${sets.length} reports, ${mine.size} addresses, messages ${sum(mine, 'messages')} against ${sum(theirs, 'messages')}, aligned ${sum(mine, 'aligned')} against ${sum(theirs, 'aligned')}, ${different} different`,
  );
  process.exitCode = different === 0 ? 0 : 1;
} finally {
  docker('rm', '-f', name);
  rmSync(work, { recursive: true });
}
