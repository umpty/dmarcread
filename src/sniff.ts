type Kind = 'gzip' | 'zip' | 'xml' | 'json' | 'mail' | 'mbox' | 'outlook' | 'other';

export type Sniffed = { readonly kind: Kind; readonly label: string };

const starts = (bytes: Uint8Array, ...values: number[]) =>
  values.every((value, index) => bytes[index] === value);

const reportNames = /\.(xml|gz|gzip|zip|eml|msg|mbox)$/i;

/** Whether a file with this name was meant to hold a report. */
export function looksLikeReport(name: string): boolean {
  return reportNames.test(name);
}

/** What a file is, by its first bytes. The name only decides for mail, which has no marker of its own. */
export function sniff(bytes: Uint8Array, name: string): Sniffed {
  if (bytes.length === 0) {
    return { kind: 'other', label: 'empty' };
  }
  if (starts(bytes, 0x1f, 0x8b)) {
    return { kind: 'gzip', label: 'gzip' };
  }
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04) || starts(bytes, 0x50, 0x4b, 0x05, 0x06)) {
    return { kind: 'zip', label: 'zip' };
  }
  if (starts(bytes, 0xd0, 0xcf, 0x11, 0xe0)) {
    return { kind: 'outlook', label: 'Outlook or Office' };
  }
  if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) {
    return { kind: 'other', label: 'PDF' };
  }
  if (
    starts(bytes, 0x89, 0x50, 0x4e, 0x47) ||
    starts(bytes, 0xff, 0xd8, 0xff) ||
    starts(bytes, 0x47, 0x49, 0x46, 0x38)
  ) {
    return { kind: 'other', label: 'image' };
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 8192));
  const text = head.replace(/^\uFEFF/, '').trimStart();
  if (text.startsWith('<')) {
    return { kind: 'xml', label: 'XML' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { kind: 'xml', label: 'XML' };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { kind: 'xml', label: 'XML' };
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    return { kind: 'json', label: 'JSON' };
  }
  if (/^From \S+ [^\r\n]*\r?\n[\x21-\x39\x3b-\x7e]+:/.test(text)) {
    return { kind: 'mbox', label: 'mail box' };
  }
  const headers = /^(?:[\x21-\x39\x3b-\x7e]+:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*\r?\n)+/.exec(text);
  const mail =
    headers !== null &&
    /^(received|from|mime-version|content-type|return-path|delivered-to|date|message-id):/im.test(
      headers[0],
    );
  if (mail || /\.eml$/i.test(name)) {
    return { kind: 'mail', label: 'mail' };
  }
  return { kind: 'other', label: 'text or data' };
}
