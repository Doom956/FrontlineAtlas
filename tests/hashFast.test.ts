// hashState's tile arrays (sim/hash.ts mixU16, mixU8): the zero runs are skipped with powers of the FNV prime, which
// must give exactly the number the plain byte-by-byte mixInt loops give, for any length, values and runs.
import { describe, expect, it } from 'vitest';
import { hashParts } from '../src/sim/hash';

const { mixInt, mixU16, mixU8 } = hashParts;

function plainU16(h: number, a: Uint16Array): number {
  let i = 0;
  for (; i + 1 < a.length; i += 2) h = mixInt(h, a[i] | (a[i + 1] << 16));
  if (i < a.length) h = mixInt(h, a[i]);
  return h;
}
function plainU8(h: number, a: Uint8Array): number {
  let k = 0;
  for (; k + 3 < a.length; k += 4) h = mixInt(h, a[k] | (a[k + 1] << 8) | (a[k + 2] << 16) | (a[k + 3] << 24));
  for (; k < a.length; k++) h = mixInt(h, a[k]);
  return h;
}
/** A seeded stream (xorshift) so the cases repeat. */
function stream(seed: number): () => number {
  let x = seed | 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

describe('hashState tile arrays', () => {
  it('match the plain mixInt loops: odd and even lengths, long zero runs, big and small values', () => {
    const rnd = stream(7);
    for (const n of [0, 1, 2, 3, 4, 5, 7, 8, 9, 4095, 4096, 4097, 9000, 20001]) {
      for (const zeroShare of [0, 0.5, 0.97, 1]) {
        const a16 = new Uint16Array(n);
        const a8 = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (rnd() < zeroShare) continue;
          const big = rnd() < 0.2;
          a16[i] = big ? Math.floor(rnd() * 65536) : 1 + Math.floor(rnd() * 255);
          a8[i] = 1 + Math.floor(rnd() * 255);
        }
        const h0 = 0x811c9dc5 ^ n;
        expect(mixU16(h0, a16)).toBe(plainU16(h0, a16));
        expect(mixU8(h0, a8)).toBe(plainU8(h0, a8));
      }
    }
  });
});
