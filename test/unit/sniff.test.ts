import { expect, test } from 'vitest';
import { looksLikeReport, sniff } from '../../src/sniff.ts';
import { bytes } from '../support/generate.ts';

test('what a file is comes from its first bytes', () => {
  const kind = (data: Uint8Array, name = 'x') => sniff(data, name).kind;
  expect(kind(new Uint8Array([0x1f, 0x8b, 8]))).toBe('gzip');
  expect(kind(bytes('PK\u0003\u0004'))).toBe('zip');
  expect(kind(bytes('PK\u0005\u0006'))).toBe('zip');
  expect(kind(bytes('  \n<?xml version="1.0"?><feedback/>'))).toBe('xml');
  expect(kind(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c, 0x61]))).toBe('xml');
  expect(kind(new Uint8Array([0xff, 0xfe, 0x3c, 0]))).toBe('xml');
  expect(kind(new Uint8Array([0xfe, 0xff, 0, 0x3c]))).toBe('xml');
  expect(kind(bytes('{"a":1}'))).toBe('json');
  expect(kind(bytes('[1]'))).toBe('json');
  expect(kind(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe('outlook');
  expect(kind(bytes('From: a@b.test\r\nSubject: x\r\n\r\nbody'))).toBe('mail');
  expect(kind(bytes('Received: from a\r\n by b;\r\n x\r\nTo: c\r\n\r\n'))).toBe('mail');
  expect(kind(bytes('whatever'), 'a.eml')).toBe('mail');
  expect(kind(bytes('whatever'))).toBe('other');
  expect(kind(bytes('Title: just a note\r\n\r\ntext'))).toBe('other');
  expect(kind(new Uint8Array(0))).toBe('other');
});

test('a name that looks like a report is one that was meant to be', () => {
  for (const name of ['a.xml', 'a.xml.gz', 'a.GZ', 'a.zip', 'a.eml', 'a.msg', 'a.gzip']) {
    expect(looksLikeReport(name), name).toBe(true);
  }
  for (const name of ['a.txt', 'a.pdf', 'a', 'xml', 'a.xml.bak']) {
    expect(looksLikeReport(name), name).toBe(false);
  }
});
