const hidden = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function mark(character: string): string {
  const code = character.codePointAt(0) ?? 0;
  return `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
}

/** Text from a stranger, as one line that shows every character that could deceive a reader. */
export function safe(text: string, limit = 120): string {
  let out = '';
  let used = 0;
  for (const character of text) {
    const piece =
      character === ' '
        ? character
        : hidden.test(character) || /\p{Surrogate}/u.test(character)
          ? mark(character)
          : character;
    if (used + 1 > limit) {
      return `${out}...`;
    }
    out += piece;
    used += 1;
  }
  return out;
}
