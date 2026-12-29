import { expect, test } from 'vitest';
import { Refused } from '../../src/refuse.ts';
import { walk } from '../../src/xml.ts';

function events(text: string): string[] {
  const out: string[] = [];
  walk(text, {
    open: (name, depth) => out.push(`<${name}@${depth}`),
    text: (value) => out.push(`"${value}"`),
    close: (name) => out.push(`/${name}`),
  });
  return out;
}

const refused = (text: string) => {
  try {
    walk(text, { open: () => undefined, text: () => undefined, close: () => undefined });
  } catch (error) {
    if (error instanceof Refused) {
      return error.message;
    }
    throw error;
  }
  return 'accepted';
};

test('elements, text, comments, instructions and a byte order mark', () => {
  expect(
    events(
      '\uFEFF<?xml version="1.0"?><!-- x --><a b="1>2" c=\'>\'><b>x &amp; &#65; &#x42;</b><c/></a>',
    ),
  ).toEqual(['<a@0', '<b@1', '"x & A B"', '/b', '<c@1', '/c', '/a']);
});

test('names with a prefix and in capitals are read by their local name', () => {
  expect(events('<dm:Feedback xmlns:dm="x"><dm:Org_Name>a</dm:Org_Name></dm:Feedback>')).toEqual([
    '<feedback@0',
    '<org_name@1',
    '"a"',
    '/org_name',
    '/feedback',
  ]);
});

test('a CDATA section is text and is not decoded', () => {
  expect(events('<a><![CDATA[<b>&amp;]]></a>')).toEqual(['<a@0', '"<b>&amp;"', '/a']);
});

test('an unknown entity is left as it is and nothing is expanded', () => {
  expect(events('<a>AT&T &nbsp; &#0; &#xD800;</a>')).toEqual([
    '<a@0',
    '"AT&T &nbsp; &#0; &#xD800;"',
    '/a',
  ]);
});

test('a document type is skipped, unless it declares entities', () => {
  expect(events('<!DOCTYPE feedback [ <!ELEMENT a ANY> ]><a/>')).toEqual(['<a@0', '/a']);
  expect(refused('<!DOCTYPE a [ <!ENTITY x "y"> ]><a>&x;</a>')).toMatch(/entities/);
  const laughs = `<!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><l>&b;</l>`;
  expect(refused(laughs)).toMatch(/entities/);
  expect(refused('<a/><!DOCTYPE a>')).toMatch(/entities/);
  expect(refused('<!DOCTYPE a [ "unfinished')).toMatch(/cut off/);
});

test('a document that is cut off is refused wherever the cut is', () => {
  const full = '<?xml version="1.0"?><!-- c --><a x="1"><b><![CDATA[t]]></b></a>';
  for (let length = 1; length < full.length; length += 1) {
    expect(refused(full.slice(0, length)), full.slice(0, length)).not.toBe('accepted');
  }
  expect(refused(full)).toBe('accepted');
});

test('what is not well formed is refused', () => {
  expect(refused('<a><b></a></b>')).toMatch(/order/);
  expect(refused('<a></a><b/>')).toMatch(/second root/);
  expect(refused('<a></a>text')).toMatch(/after the report/);
  expect(refused('text<a/>')).toMatch(/not an XML/);
  expect(refused('')).toMatch(/not an XML/);
  expect(refused('< a/>')).toMatch(/name/);
  expect(refused('<a>')).toMatch(/cut off/);
  expect(refused('<a x="1></a>')).toMatch(/cut off/);
  expect(refused(`<a ${'x'.repeat(9000)}`)).toMatch(/cut off/);
});

test('elements nested too deep are refused', () => {
  expect(refused('<a>'.repeat(40))).toMatch(/too deep/);
  expect(refused('<a>'.repeat(30) + '</a>'.repeat(30))).toBe('accepted');
});

test('a tag with a very long attribute is read', () => {
  expect(refused(`<a x="${'y'.repeat(20_000)}"/>`)).toBe('accepted');
});
