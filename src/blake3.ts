const IV = new Uint32Array([
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
]);

const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function g(
  s: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
  mx: number,
  my: number,
): void {
  s[a] = ((s[a] ?? 0) + (s[b] ?? 0) + mx) >>> 0;
  s[d] = rotr((s[d] ?? 0) ^ (s[a] ?? 0), 16) >>> 0;
  s[c] = ((s[c] ?? 0) + (s[d] ?? 0)) >>> 0;
  s[b] = rotr((s[b] ?? 0) ^ (s[c] ?? 0), 12) >>> 0;
  s[a] = ((s[a] ?? 0) + (s[b] ?? 0) + my) >>> 0;
  s[d] = rotr((s[d] ?? 0) ^ (s[a] ?? 0), 8) >>> 0;
  s[c] = ((s[c] ?? 0) + (s[d] ?? 0)) >>> 0;
  s[b] = rotr((s[b] ?? 0) ^ (s[c] ?? 0), 7) >>> 0;
}

function round(s: Uint32Array, m: Uint32Array): void {
  g(s, 0, 4, 8, 12, m[0] ?? 0, m[1] ?? 0);
  g(s, 1, 5, 9, 13, m[2] ?? 0, m[3] ?? 0);
  g(s, 2, 6, 10, 14, m[4] ?? 0, m[5] ?? 0);
  g(s, 3, 7, 11, 15, m[6] ?? 0, m[7] ?? 0);
  g(s, 0, 5, 10, 15, m[8] ?? 0, m[9] ?? 0);
  g(s, 1, 6, 11, 12, m[10] ?? 0, m[11] ?? 0);
  g(s, 2, 7, 8, 13, m[12] ?? 0, m[13] ?? 0);
  g(s, 3, 4, 9, 14, m[14] ?? 0, m[15] ?? 0);
}

function compress(
  cv: Uint32Array,
  blockWords: Uint32Array,
  counter: bigint,
  blockLen: number,
  flags: number,
): Uint32Array {
  const s = new Uint32Array(16);
  s.set(cv, 0);
  s.set(IV.subarray(0, 4), 8);
  s[12] = Number(counter & 0xffffffffn);
  s[13] = Number((counter >> 32n) & 0xffffffffn);
  s[14] = blockLen >>> 0;
  s[15] = flags >>> 0;
  let m = new Uint32Array(blockWords);
  for (let r = 0; r < 7; r++) {
    round(s, m);
    if (r < 6) {
      const next = new Uint32Array(16);
      for (let i = 0; i < 16; i++) next[i] = m[PERM[i] ?? 0] ?? 0;
      m = next;
    }
  }
  const out = new Uint32Array(8);
  for (let i = 0; i < 8; i++) out[i] = ((s[i] ?? 0) ^ (s[i + 8] ?? 0)) >>> 0;
  return out;
}

function blockWords(
  bytes: Uint8Array,
  start: number,
  len: number,
): Uint32Array {
  const buf = new Uint8Array(64);
  buf.set(bytes.subarray(start, start + len));
  const view = new DataView(buf.buffer);
  const words = new Uint32Array(16);
  for (let i = 0; i < 16; i++) words[i] = view.getUint32(i * 4, true);
  return words;
}

function chunkOutput(
  bytes: Uint8Array,
  start: number,
  len: number,
  counter: bigint,
): { cv: Uint32Array; words: Uint32Array; blockLen: number; flags: number } {
  let cv: Uint32Array = new Uint32Array(IV);
  let offset = 0;
  let blocks = 0;
  while (len - offset > 64) {
    const flags = blocks === 0 ? CHUNK_START : 0;
    cv = compress(
      cv,
      blockWords(bytes, start + offset, 64),
      counter,
      64,
      flags,
    );
    offset += 64;
    blocks++;
  }
  const rem = len - offset;
  const flags = (blocks === 0 ? CHUNK_START : 0) | CHUNK_END;
  return {
    cv,
    words: blockWords(bytes, start + offset, rem),
    blockLen: rem,
    flags,
  };
}

function parentWords(left: Uint32Array, right: Uint32Array): Uint32Array {
  const words = new Uint32Array(16);
  words.set(left, 0);
  words.set(right, 8);
  return words;
}

function toHex(words: Uint32Array): string {
  const bytes = new Uint8Array(32);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < 8; i++) view.setUint32(i * 4, words[i] ?? 0, true);
  return bytes.toHex();
}

export function blake3Hex(bytes: Uint8Array): string {
  if (bytes.length <= 1024) {
    const out = chunkOutput(bytes, 0, bytes.length, 0n);
    return toHex(
      compress(out.cv, out.words, 0n, out.blockLen, out.flags | ROOT),
    );
  }
  const stack: Uint32Array[] = [];
  let counter = 0n;
  let offset = 0;
  while (bytes.length - offset > 1024) {
    const out = chunkOutput(bytes, offset, 1024, counter);
    let cv = compress(out.cv, out.words, counter, out.blockLen, out.flags);
    counter++;
    let total = counter;
    while ((total & 1n) === 0n) {
      const left = stack.pop();
      if (!left) break;
      cv = compress(IV, parentWords(left, cv), 0n, 64, PARENT);
      total >>= 1n;
    }
    stack.push(cv);
    offset += 1024;
  }
  const last = chunkOutput(bytes, offset, bytes.length - offset, counter);
  let cv = compress(last.cv, last.words, counter, last.blockLen, last.flags);
  while (stack.length > 1) {
    const left = stack.pop();
    if (!left) break;
    cv = compress(IV, parentWords(left, cv), 0n, 64, PARENT);
  }
  const left = stack.pop();
  if (!left) return toHex(cv);
  return toHex(compress(IV, parentWords(left, cv), 0n, 64, PARENT | ROOT));
}

export async function sha256Digest(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  return "sha256:" +
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
}

export async function matchesDigest(
  bytes: Uint8Array<ArrayBuffer>,
  expected: unknown,
): Promise<boolean> {
  if (typeof expected !== "string") return false;
  if (expected.startsWith("sha256:")) {
    return expected === await sha256Digest(bytes);
  }
  if (expected.startsWith("blake3:")) {
    return expected === "blake3:" + blake3Hex(bytes);
  }
  return false;
}
