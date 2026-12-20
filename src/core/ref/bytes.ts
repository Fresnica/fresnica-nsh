// Pure-TS RFC 4648 base64 + UTF-8 codec shim replacing @exodus/bytes for NSH runtime.
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function fromBase64(input: string, _options?: { padding?: boolean }): Uint8Array {
  if (typeof input !== 'string') throw new TypeError('base64 input must be a string');
  if (input.length === 0) return new Uint8Array(0);
  if (input.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input)) {
    throw new Error('invalid base64');
  }
  const pad = input.endsWith('==') ? 2 : input.endsWith('=') ? 1 : 0;
  const outLen = (input.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let oi = 0;
  for (let i = 0; i < input.length; i += 4) {
    const a = B64_LOOKUP[input.charCodeAt(i)];
    const b = B64_LOOKUP[input.charCodeAt(i + 1)];
    const c = input.charCodeAt(i + 2) === 61 ? 0 : B64_LOOKUP[input.charCodeAt(i + 2)];
    const d = input.charCodeAt(i + 3) === 61 ? 0 : B64_LOOKUP[input.charCodeAt(i + 3)];
    if (a === 255 || b === 255 || c === 255 || d === 255) {
      throw new Error('invalid base64');
    }
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (oi < outLen) out[oi++] = (triple >> 16) & 0xff;
    if (oi < outLen) out[oi++] = (triple >> 8) & 0xff;
    if (oi < outLen) out[oi++] = triple & 0xff;
  }
  if (pad === 2 && (B64_LOOKUP[input.charCodeAt(input.length - 3)] & 0x0f) !== 0) {
    throw new Error('non-canonical base64');
  }
  if (pad === 1 && (B64_LOOKUP[input.charCodeAt(input.length - 2)] & 0x03) !== 0) {
    throw new Error('non-canonical base64');
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < len;
    const hasC = i + 2 < len;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += hasB ? B64_CHARS[(triple >> 6) & 0x3f] : '=';
    out += hasC ? B64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function utf8fromString(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      if (i + 1 >= str.length) throw new Error('unpaired surrogate');
      const low = str.charCodeAt(++i);
      if (low < 0xdc00 || low > 0xdfff) throw new Error('unpaired surrogate');
      cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      throw new Error('unpaired surrogate');
    }
    if (cp <= 0x7f) {
      out.push(cp);
    } else if (cp <= 0x7ff) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

export function utf8toString(bytes: Uint8Array, _options?: { fatal?: boolean }): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i >= bytes.length) throw new Error('invalid utf8');
      const b1 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80) throw new Error('invalid utf8');
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) throw new Error('invalid utf8');
      out += String.fromCharCode(cp);
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 1 >= bytes.length) throw new Error('invalid utf8');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw new Error('invalid utf8');
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) throw new Error('invalid utf8');
      out += String.fromCharCode(cp);
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 2 >= bytes.length) throw new Error('invalid utf8');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) throw new Error('invalid utf8');
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) throw new Error('invalid utf8');
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    } else {
      throw new Error('invalid utf8');
    }
  }
  return out;
}
