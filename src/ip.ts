export type Address = {
  readonly text: string;
  readonly network: string;
};

const invalid = (text: string): Address => ({ text, network: 'invalid address' });

function octets(text: string): number[] | undefined {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part))) {
    return undefined;
  }
  const numbers = parts.map(Number);
  return numbers.every((number) => number <= 255) ? numbers : undefined;
}

function groups(text: string): number[] | undefined {
  let rest = text;
  const tail: number[] = [];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(rest)?.[1];
  if (dotted !== undefined) {
    const found = octets(dotted);
    if (found === undefined) {
      return undefined;
    }
    rest = `${rest.slice(0, -dotted.length)}0:0`;
    tail.push((found[0] ?? 0) * 256 + (found[1] ?? 0), (found[2] ?? 0) * 256 + (found[3] ?? 0));
  }
  const halves = rest.split('::');
  if (halves.length > 2 || /:::/.test(rest)) {
    return undefined;
  }
  const side = (half: string) => (half === '' ? [] : half.split(':'));
  const head = side(halves[0] ?? '');
  const back = halves.length === 2 ? side(halves[1] ?? '') : [];
  const all = [...head, ...back];
  if (!all.every((part) => /^[0-9a-f]{1,4}$/i.test(part))) {
    return undefined;
  }
  const missing = 8 - all.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return undefined;
  }
  const numbers = [
    ...head,
    ...Array<string>(halves.length === 2 ? missing : 0).fill('0'),
    ...back,
  ].map((part) => Number.parseInt(part, 16));
  if (tail.length > 0) {
    numbers.splice(6, 2, ...tail);
  }
  return numbers;
}

function compress(numbers: readonly number[]): string {
  let best = { start: -1, length: 0 };
  for (let start = 0; start < 8; start += 1) {
    let length = 0;
    while (start + length < 8 && numbers[start + length] === 0) {
      length += 1;
    }
    if (length > best.length) {
      best = { start, length };
    }
  }
  const hex = (list: readonly number[]) => list.map((number) => number.toString(16)).join(':');
  if (best.length < 2) {
    return hex(numbers);
  }
  return `${hex(numbers.slice(0, best.start))}::${hex(numbers.slice(best.start + best.length))}`;
}

/** The address in its usual form, and the network it belongs to: a /24 for IPv4 and a /48 for IPv6. */
export function address(raw: string): Address {
  const text = raw.trim();
  const four = octets(text);
  if (four !== undefined) {
    return { text: four.join('.'), network: `${four.slice(0, 3).join('.')}.0/24` };
  }
  if (text.includes(':')) {
    const six = groups(text);
    if (six !== undefined) {
      const mapped = six.slice(0, 5).every((number) => number === 0) && six[5] === 0xffff;
      if (mapped) {
        const low = six[6] ?? 0;
        const high = six[7] ?? 0;
        const found = [low >> 8, low & 255, high >> 8, high & 255];
        return { text: found.join('.'), network: `${found.slice(0, 3).join('.')}.0/24` };
      }
      return {
        text: compress(six),
        network: `${compress([...six.slice(0, 3), 0, 0, 0, 0, 0])}/48`,
      };
    }
  }
  return invalid(text);
}
