import { expect, test } from 'vitest';
import { safe } from '../../src/safe.ts';

test('plain text stays as it is', () => {
  expect(safe('Receiver A, example.com')).toBe('Receiver A, example.com');
});

test('control characters, line breaks and tabs are written out', () => {
  expect(safe('a\nb\tc\u001b[31m')).toBe('a<U+000A>b<U+0009>c<U+001B>[31m');
});

test('characters that reorder or hide text are written out', () => {
  expect(safe('gnp.\u202Eexe')).toBe('gnp.<U+202E>exe');
  expect(safe('pay\u200Bpal')).toBe('pay<U+200B>pal');
  expect(safe('a\u2028b\u00a0c\u3000d')).toBe('a<U+2028>b<U+00A0>c<U+3000>d');
  expect(safe('\uFEFFx')).toBe('<U+FEFF>x');
});

test('a lone surrogate and a private use character are written out', () => {
  expect(safe('x\ud800y')).toBe('x<U+D800>y');
  expect(safe('\ue000')).toBe('<U+E000>');
});

test('letters of other scripts and emoji stay', () => {
  expect(safe('münchen 東京')).toBe('münchen 東京');
});

test('long text is cut and says so', () => {
  expect(safe('a'.repeat(200), 10)).toBe(`${'a'.repeat(10)}...`);
  expect(safe('a'.repeat(10), 10)).toBe('a'.repeat(10));
});
