import { Refused } from './refuse.ts';

export type Handler = {
  readonly open: (name: string, depth: number) => void;
  readonly text: (text: string) => void;
  readonly close: (name: string, depth: number) => void;
};

const maxDepth = 32;
const names = /[^\s/>]+/y;
const known: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function entity(match: string, body: string): string {
  const named = known[body];
  if (named !== undefined) {
    return named;
  }
  const code = /^#x([0-9a-f]+)$/i.exec(body)?.[1];
  const decimal = /^#(\d+)$/.exec(body)?.[1];
  const number =
    code === undefined
      ? decimal === undefined
        ? Number.NaN
        : Number(decimal)
      : Number.parseInt(code, 16);
  const allowed =
    [9, 10, 13].includes(number) ||
    (number >= 32 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff));
  return allowed ? String.fromCodePoint(number) : match;
}

function decode(text: string): string {
  return text.includes('&') ? text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, entity) : text;
}

function local(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1).toLowerCase();
}

function skipTag(text: string, from: number): { end: number; empty: boolean } {
  let at = from;
  for (;;) {
    const found = /[>"']/.exec(text.slice(at, at + 4096));
    if (found === null) {
      if (at + 4096 >= text.length) {
        throw new Refused('cut off inside a tag');
      }
      at += 4096;
      continue;
    }
    const index = at + found.index;
    const character = text.charAt(index);
    if (character === '>') {
      return { end: index + 1, empty: text.charAt(index - 1) === '/' };
    }
    const close = text.indexOf(character, index + 1);
    if (close < 0) {
      throw new Refused('cut off inside a tag');
    }
    at = close + 1;
  }
}

function skipDoctype(text: string, from: number): number {
  let at = from;
  let nest = 0;
  for (; at < text.length; at += 1) {
    const character = text.charAt(at);
    if (character === '"' || character === "'") {
      const close = text.indexOf(character, at + 1);
      if (close < 0) {
        break;
      }
      at = close;
    } else if (character === '[') {
      nest += 1;
    } else if (character === ']') {
      nest -= 1;
    } else if (character === '>' && nest <= 0) {
      return at + 1;
    }
  }
  throw new Refused('cut off inside the document type');
}

function after(text: string, marker: string, from: number, what: string): number {
  const end = text.indexOf(marker, from);
  if (end < 0) {
    throw new Refused(`cut off inside ${what}`);
  }
  return end + marker.length;
}

/**
 * Walks a document and tells the handler what it sees. Entities that a document declares are never
 * expanded, a document type with declarations is refused, and an unfinished document is refused.
 */
export function walk(text: string, handler: Handler): void {
  const stack: string[] = [];
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let rooted = false;
  while (at < text.length) {
    const lt = text.indexOf('<', at);
    const between = text.slice(at, lt < 0 ? text.length : lt);
    if (between !== '') {
      if (stack.length > 0) {
        handler.text(decode(between));
      } else if (between.trim() !== '') {
        throw new Refused(rooted ? 'text after the report' : 'not an XML document');
      }
    }
    if (lt < 0) {
      break;
    }
    if (text.startsWith('<!--', lt)) {
      at = after(text, '-->', lt + 4, 'a comment');
    } else if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end < 0) {
        throw new Refused('cut off inside a CDATA section');
      }
      if (stack.length > 0) {
        handler.text(text.slice(lt + 9, end));
      }
      at = end + 3;
    } else if (text.startsWith('<?', lt)) {
      at = after(text, '?>', lt + 2, 'an instruction');
    } else if (text.startsWith('<!', lt)) {
      const end = skipDoctype(text, lt + 2);
      if (/<!ENTITY/i.test(text.slice(lt, end)) || rooted || stack.length > 0) {
        throw new Refused('the document type declares entities, which are not read');
      }
      at = end;
    } else if (text.startsWith('</', lt)) {
      const end = text.indexOf('>', lt);
      if (end < 0) {
        throw new Refused('cut off inside a closing tag');
      }
      const name = local(text.slice(lt + 2, end).trim());
      if (stack.pop() !== name) {
        throw new Refused('tags that do not close in order');
      }
      handler.close(name, stack.length);
      at = end + 1;
    } else {
      names.lastIndex = lt + 1;
      const found = names.exec(text);
      if (found === null) {
        throw new Refused('a tag without a name');
      }
      const name = local(found[0]);
      if (stack.length === 0 && rooted) {
        throw new Refused('a second root element');
      }
      if (stack.length >= maxDepth) {
        throw new Refused('elements nested too deep');
      }
      const { end, empty } = skipTag(text, lt + 1 + found[0].length);
      rooted = true;
      handler.open(name, stack.length);
      if (empty) {
        handler.close(name, stack.length);
      } else {
        stack.push(name);
      }
      at = end;
    }
  }
  if (stack.length > 0) {
    throw new Refused('cut off: the report does not end');
  }
  if (!rooted) {
    throw new Refused('not an XML document');
  }
}
