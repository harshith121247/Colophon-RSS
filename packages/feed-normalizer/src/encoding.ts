/**
 * Turns feed bytes into text. Order (ROADMAP Phase 4): byte-order mark → HTTP charset →
 * XML declaration → UTF-8. Decoding uses Node's built-in TextDecoder (full ICU), so
 * windows-1252, ISO-8859-x, Shift_JIS, GB18030 and friends need no extra library; UTF-32,
 * which TextDecoder lacks, is decoded by hand.
 */

export interface DecodedText {
  text: string;
  /** The encoding actually used. */
  encoding: string;
  /** Where the choice came from. */
  source: 'bom' | 'http' | 'xml-declaration' | 'default';
}

interface Signature {
  encoding: string;
  skip: number;
  source: 'bom' | 'xml-declaration';
}

/**
 * Byte-order marks and, failing that, the XML 1.0 Appendix F signatures of `<?` / `<` in
 * UTF-16 and UTF-32 (a document whose every character is two or four bytes wide hides its
 * own encoding declaration). UTF-32 marks are checked before UTF-16, since `FF FE 00 00`
 * also starts with the UTF-16LE mark.
 */
function fromSignature(bytes: Uint8Array): Signature | null {
  const [a, b, c, d] = [bytes[0], bytes[1], bytes[2], bytes[3]];
  if (a === 0x00 && b === 0x00 && c === 0xfe && d === 0xff)
    return { encoding: 'utf-32be', skip: 4, source: 'bom' };
  if (a === 0xff && b === 0xfe && c === 0x00 && d === 0x00)
    return { encoding: 'utf-32le', skip: 4, source: 'bom' };
  if (a === 0xef && b === 0xbb && c === 0xbf) return { encoding: 'utf-8', skip: 3, source: 'bom' };
  if (a === 0xff && b === 0xfe) return { encoding: 'utf-16le', skip: 2, source: 'bom' };
  if (a === 0xfe && b === 0xff) return { encoding: 'utf-16be', skip: 2, source: 'bom' };
  if (a === 0x00 && b === 0x00 && c === 0x00 && d === 0x3c)
    return { encoding: 'utf-32be', skip: 0, source: 'xml-declaration' };
  if (a === 0x3c && b === 0x00 && c === 0x00 && d === 0x00)
    return { encoding: 'utf-32le', skip: 0, source: 'xml-declaration' };
  if (a === 0x00 && b === 0x3c && c === 0x00 && d === 0x3f)
    return { encoding: 'utf-16be', skip: 0, source: 'xml-declaration' };
  if (a === 0x3c && b === 0x00 && c === 0x3f && d === 0x00)
    return { encoding: 'utf-16le', skip: 0, source: 'xml-declaration' };
  return null;
}

/** TextDecoder has no UTF-32; it is simple enough to decode by hand. */
function decodeUtf32(bytes: Uint8Array, littleEndian: boolean): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let i = 0; i + 3 < bytes.length; i += 4) {
    const cp = view.getUint32(i, littleEndian);
    out.push(cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\uFFFD');
  }
  return out.join('');
}

function decodeAs(encoding: string, bytes: Uint8Array): string {
  if (encoding === 'utf-32le' || encoding === 'utf-32be')
    return decodeUtf32(bytes, encoding === 'utf-32le');
  return new TextDecoder(encoding).decode(bytes);
}

function supported(label: string): string | null {
  try {
    return new TextDecoder(label.trim().toLowerCase()).encoding;
  } catch {
    return null;
  }
}

/** `charset=` from a Content-Type header, if any. */
export function charsetFromContentType(contentType: string | null | undefined): string | null {
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? '');
  return match?.[1] ?? null;
}

/** `encoding="…"` from the XML declaration, read from the ASCII-compatible prefix. */
function fromXmlDeclaration(bytes: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 512));
  const match = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/.exec(head);
  return match?.[1] ?? null;
}

export function decodeFeedBytes(bytes: Uint8Array, contentType?: string | null): DecodedText {
  const signature = fromSignature(bytes);
  if (signature) {
    return {
      text: decodeAs(signature.encoding, bytes.subarray(signature.skip)),
      encoding: signature.encoding,
      source: signature.source,
    };
  }
  const candidates: [string | null, DecodedText['source']][] = [
    [charsetFromContentType(contentType), 'http'],
    [fromXmlDeclaration(bytes), 'xml-declaration'],
  ];
  for (const [label, source] of candidates) {
    const encoding = label ? supported(label) : null;
    // A wide-encoding label on bytes that read as ASCII is wrong (we would not have read the
    // label otherwise); ignore it rather than produce garbage.
    if (encoding && !encoding.startsWith('utf-16')) {
      return { text: new TextDecoder(encoding).decode(bytes), encoding, source };
    }
  }
  return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8', source: 'default' };
}
