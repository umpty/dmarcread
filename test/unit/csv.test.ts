import { expect, test } from 'vitest';
import { toCsv } from '../../src/csv.ts';

test('cells with commas, quotes and line breaks are quoted', () => {
  expect(toCsv([['a,b', 'say "hi"', 'x\ny', 'plain']])).toBe('"a,b","say ""hi""","x\ny",plain\r\n');
});

test('a cell that a spreadsheet would run as a formula starts with an apostrophe', () => {
  for (const cell of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) {
    expect(
      toCsv([[cell]]).startsWith(`'${cell}`) || toCsv([[cell]]).startsWith(`"'${cell}`),
      cell,
    ).toBe(true);
  }
});
