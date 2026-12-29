import { expect, test } from 'vitest';
import { address } from '../../src/ip.ts';

test('an IPv4 address belongs to its /24', () => {
  expect(address(' 203.0.113.77 ')).toEqual({ text: '203.0.113.77', network: '203.0.113.0/24' });
});

test('an IPv6 address is written in its short form and belongs to its /48', () => {
  expect(address('2001:0DB8:0000:0000:0000:0000:0000:0001')).toEqual({
    text: '2001:db8::1',
    network: '2001:db8::/48',
  });
  expect(address('2001:db8:1:2:3:4:5:6').network).toBe('2001:db8:1::/48');
  expect(address('::1').text).toBe('::1');
});

test('an IPv4 address inside IPv6 is the IPv4 address', () => {
  expect(address('::ffff:192.0.2.10')).toEqual({ text: '192.0.2.10', network: '192.0.2.0/24' });
  expect(address('64:ff9b::192.0.2.33').network).toBe('64:ff9b::/48');
});

test('what is not an address is kept as text and gets no network of its own', () => {
  for (const text of [
    '',
    '999.1.1.1',
    '1.2.3',
    '01.2.3.4',
    '1.2.3.4.5',
    'a::b::c',
    '1:2:3',
    'gggg::1',
    'example.com',
    ':::',
    '1.2.3.4/24',
  ]) {
    expect(address(text).network, text).toBe('invalid address');
  }
});
