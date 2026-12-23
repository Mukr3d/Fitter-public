/* scrypt password hashing and checking in plain JavaScript (no build step).
 *
 * The server stores passwords as "scrypt$N$r$p$salt$digest" (see
 * app/security.py). The app keeps the same hash in its local copy of the data,
 * so it can check a password offline with the same format.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const W = new Uint32Array(64);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function compress(state, bytes, offset) {
  const w = W;
  for (let i = 0; i < 16; i += 1) {
    const j = offset + i * 4;
    w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3];
  }
  for (let i = 16; i < 64; i += 1) {
    const x = w[i - 15];
    const y = w[i - 2];
    const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
    const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
  let a = state[0], b = state[1], c = state[2], d = state[3];
  let e = state[4], f = state[5], g = state[6], h = state[7];
  for (let i = 0; i < 64; i += 1) {
    const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
    const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0;
    d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

function finish(state, rest, totalLen) {
  const r = rest.length;
  const padLen = 64 - ((r + 8) % 64);
  const buf = new Uint8Array(r + padLen + 8);
  buf.set(rest, 0);
  buf[r] = 0x80;
  const bits = totalLen * 8;
  const hi = Math.floor(bits / 0x100000000);
  const lo = bits >>> 0;
  const p = buf.length - 8;
  buf[p] = hi >>> 24; buf[p + 1] = (hi >>> 16) & 255; buf[p + 2] = (hi >>> 8) & 255; buf[p + 3] = hi & 255;
  buf[p + 4] = lo >>> 24; buf[p + 5] = (lo >>> 16) & 255; buf[p + 6] = (lo >>> 8) & 255; buf[p + 7] = lo & 255;
  for (let i = 0; i < buf.length; i += 64) compress(state, buf, i);
}

function sha256(data) {
  const state = new Uint32Array(INIT);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let off = 0;
  for (; off + 64 <= bytes.length; off += 64) compress(state, bytes, off);
  const rest = bytes.slice(off);
  finish(state, rest, bytes.length);
  return stateToBytes(state);
}

function stateToBytes(state) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i += 1) {
    const v = state[i];
    out[i * 4] = v >>> 24;
    out[i * 4 + 1] = (v >>> 16) & 255;
    out[i * 4 + 2] = (v >>> 8) & 255;
    out[i * 4 + 3] = v & 255;
  }
  return out;
}

/* Fast HMAC-SHA256 for the two fixed message sizes scrypt uses. The key is
 * prepared once (inner and outer pad blocks hashed), then each MAC call only
 * hashes the message itself. */
class Hmac {
  constructor(key) {
    let k = key;
    if (k.length > 64) k = sha256(k);
    const pad = new Uint8Array(64);
    const inner = new Uint32Array(INIT);
    const outer = new Uint32Array(INIT);
    pad.set(k);
    for (let i = 0; i < 64; i += 1) pad[i] ^= 0x36;
    compress(inner, pad, 0);
    pad.fill(0);
    pad.set(k);
    for (let i = 0; i < 64; i += 1) pad[i] ^= 0x5c;
    compress(outer, pad, 0);
    this.inner = inner;
    this.outer = outer;
  }

  mac(data) {
    const msg = data instanceof Uint8Array ? data : new Uint8Array(data);
    const state = new Uint32Array(this.inner);
    let off = 0;
    for (; off + 64 <= msg.length; off += 64) compress(state, msg, off);
    finish(state, msg.slice(off), msg.length + 64);
    const innerDigest = stateToBytes(state);

    const ostate = new Uint32Array(this.outer);
    finish(ostate, innerDigest, 32 + 64);
    return stateToBytes(ostate);
  }
}

function pbkdf2(password, salt, dkLen) {
  const key = password instanceof Uint8Array ? password : new TextEncoder().encode(password);
  const hmac = new Hmac(key);
  const out = new Uint8Array(dkLen);
  let pos = 0;
  let block = 1;
  while (pos < dkLen) {
    const msg = new Uint8Array(salt.length + 4);
    msg.set(salt);
    msg[salt.length] = block >>> 24;
    msg[salt.length + 1] = (block >>> 16) & 255;
    msg[salt.length + 2] = (block >>> 8) & 255;
    msg[salt.length + 3] = block & 255;
    const u = hmac.mac(msg);
    const take = Math.min(32, dkLen - pos);
    out.set(u.subarray(0, take), pos);
    pos += take;
    block += 1;
  }
  return out;
}

function salsa20_8(B) {
  const x = new Uint32Array(16);
  for (let i = 0; i < 16; i += 1) x[i] = B[i];
  for (let i = 0; i < 8; i += 2) {
    // column round
    x[4] ^= ((x[0] + x[12]) << 7) | ((x[0] + x[12]) >>> 25);
    x[8] ^= ((x[4] + x[0]) << 9) | ((x[4] + x[0]) >>> 23);
    x[12] ^= ((x[8] + x[4]) << 13) | ((x[8] + x[4]) >>> 19);
    x[0] ^= ((x[12] + x[8]) << 18) | ((x[12] + x[8]) >>> 14);

    x[9] ^= ((x[5] + x[1]) << 7) | ((x[5] + x[1]) >>> 25);
    x[13] ^= ((x[9] + x[5]) << 9) | ((x[9] + x[5]) >>> 23);
    x[1] ^= ((x[13] + x[9]) << 13) | ((x[13] + x[9]) >>> 19);
    x[5] ^= ((x[1] + x[13]) << 18) | ((x[1] + x[13]) >>> 14);

    x[14] ^= ((x[10] + x[6]) << 7) | ((x[10] + x[6]) >>> 25);
    x[2] ^= ((x[14] + x[10]) << 9) | ((x[14] + x[10]) >>> 23);
    x[6] ^= ((x[2] + x[14]) << 13) | ((x[2] + x[14]) >>> 19);
    x[10] ^= ((x[6] + x[2]) << 18) | ((x[6] + x[2]) >>> 14);

    x[3] ^= ((x[15] + x[11]) << 7) | ((x[15] + x[11]) >>> 25);
    x[7] ^= ((x[3] + x[15]) << 9) | ((x[3] + x[15]) >>> 23);
    x[11] ^= ((x[7] + x[3]) << 13) | ((x[7] + x[3]) >>> 19);
    x[15] ^= ((x[11] + x[7]) << 18) | ((x[11] + x[7]) >>> 14);

    // row round
    x[1] ^= ((x[0] + x[3]) << 7) | ((x[0] + x[3]) >>> 25);
    x[2] ^= ((x[1] + x[0]) << 9) | ((x[1] + x[0]) >>> 23);
    x[3] ^= ((x[2] + x[1]) << 13) | ((x[2] + x[1]) >>> 19);
    x[0] ^= ((x[3] + x[2]) << 18) | ((x[3] + x[2]) >>> 14);

    x[6] ^= ((x[5] + x[4]) << 7) | ((x[5] + x[4]) >>> 25);
    x[7] ^= ((x[6] + x[5]) << 9) | ((x[6] + x[5]) >>> 23);
    x[4] ^= ((x[7] + x[6]) << 13) | ((x[7] + x[6]) >>> 19);
    x[5] ^= ((x[4] + x[7]) << 18) | ((x[4] + x[7]) >>> 14);

    x[11] ^= ((x[10] + x[9]) << 7) | ((x[10] + x[9]) >>> 25);
    x[8] ^= ((x[11] + x[10]) << 9) | ((x[11] + x[10]) >>> 23);
    x[9] ^= ((x[8] + x[11]) << 13) | ((x[8] + x[11]) >>> 19);
    x[10] ^= ((x[9] + x[8]) << 18) | ((x[9] + x[8]) >>> 14);

    x[12] ^= ((x[15] + x[14]) << 7) | ((x[15] + x[14]) >>> 25);
    x[13] ^= ((x[12] + x[15]) << 9) | ((x[12] + x[15]) >>> 23);
    x[14] ^= ((x[13] + x[12]) << 13) | ((x[13] + x[12]) >>> 19);
    x[15] ^= ((x[14] + x[13]) << 18) | ((x[14] + x[13]) >>> 14);
  }
  for (let i = 0; i < 16; i += 1) B[i] = (B[i] + x[i]) | 0;
}

function blockMix(B, r, out, scratch) {
  // B: Uint32Array of 32*r words (64*r bytes), grouped as 2r blocks of 16 words.
  const Y = scratch;
  const x = new Uint32Array(16);
  const n = 2 * r;
  for (let i = 0; i < 16; i += 1) x[i] = B[(n - 1) * 16 + i];
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < 16; j += 1) x[j] ^= B[i * 16 + j];
    salsa20_8(x);
    Y.set(x, i * 16);
  }
  // Even blocks first, then odd blocks.
  let p = 0;
  for (let i = 0; i < n; i += 2) {
    out.set(Y.subarray(i * 16, i * 16 + 16), p);
    p += 16;
  }
  for (let i = 1; i < n; i += 2) {
    out.set(Y.subarray(i * 16, i * 16 + 16), p);
    p += 16;
  }
}

function wordsToBytes(words) {
  const out = new Uint8Array(words.length * 4);
  for (let i = 0; i < words.length; i += 1) {
    const v = words[i];
    out[i * 4] = v & 255;
    out[i * 4 + 1] = (v >>> 8) & 255;
    out[i * 4 + 2] = (v >>> 16) & 255;
    out[i * 4 + 3] = (v >>> 24) & 255;
  }
  return out;
}

function bytesToWords(bytes) {
  const out = new Uint32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i += 1) {
    out[i] =
      bytes[i * 4] | (bytes[i * 4 + 1] << 8) | (bytes[i * 4 + 2] << 16) | (bytes[i * 4 + 3] << 24);
  }
  return out;
}

function romix(B, N, r) {
  const words = 32 * r;
  const V = new Uint32Array(N * words);
  const X = new Uint32Array(words);
  const Y = new Uint32Array(words);
  const scratch = new Uint32Array(words);
  X.set(B);
  for (let i = 0; i < N; i += 1) {
    V.set(X, i * words);
    blockMix(X, r, Y, scratch);
    X.set(Y);
  }
  for (let i = 0; i < N; i += 1) {
    const j = X[words - 16] & (N - 1);
    for (let k = 0; k < words; k += 1) X[k] ^= V[j * words + k];
    blockMix(X, r, Y, scratch);
    X.set(Y);
  }
  return wordsToBytes(X);
}

function scryptRaw(password, salt, N, r, p, dkLen) {
  const blockBytes = 128 * r;
  const B = pbkdf2(password, salt, p * blockBytes);
  const out = new Uint8Array(p * blockBytes);
  for (let i = 0; i < p; i += 1) {
    const chunk = B.subarray(i * blockBytes, (i + 1) * blockBytes);
    const mixed = romix(bytesToWords(chunk), N, r);
    out.set(mixed, i * blockBytes);
  }
  return pbkdf2(password, out, dkLen);
}

function b64decode(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function b64encode(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function randomBytes(n) {
  const out = new Uint8Array(n);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(out);
  else for (let i = 0; i < n; i += 1) out[i] = Math.floor(Math.random() * 256);
  return out;
}

export function hashPassword(password) {
  const N = 16384, r = 8, p = 1;
  const salt = randomBytes(16);
  const digest = scryptRaw(new TextEncoder().encode(password), salt, N, r, p, 32);
  return `scrypt$${N}$${r}$${p}$${b64encode(salt)}$${b64encode(digest)}`;
}

export function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    const salt = b64decode(parts[4]);
    const expected = b64decode(parts[5]);
    const candidate = scryptRaw(new TextEncoder().encode(password), salt, N, r, p, expected.length);
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= candidate[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}
