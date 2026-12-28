import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isRead,
  overrideForMarkRead,
  overrideForMarkUnread,
  watermarkForMarkAllRead,
  type ReadOverride,
} from './read-state';

type Op =
  | { kind: 'read'; id: number }
  | { kind: 'unread'; id: number }
  | { kind: 'markAllRead'; upTo: number };

const MAX_ID = 40;

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('read' as const), id: fc.integer({ min: 1, max: MAX_ID }) }),
  fc.record({ kind: fc.constant('unread' as const), id: fc.integer({ min: 1, max: MAX_ID }) }),
  fc.record({
    kind: fc.constant('markAllRead' as const),
    upTo: fc.integer({ min: 0, max: MAX_ID }),
  }),
);

/** The obvious model: one boolean per entry. */
function naive(ops: Op[]): Set<number> {
  const read = new Set<number>();
  for (const op of ops) {
    if (op.kind === 'read') read.add(op.id);
    else if (op.kind === 'unread') read.delete(op.id);
    else for (let id = 1; id <= op.upTo; id++) read.add(id);
  }
  return read;
}

/** The sparse model the database uses: a watermark plus exceptions. */
function sparse(ops: Op[]): { watermark: number; overrides: Map<number, ReadOverride> } {
  let watermark = 0;
  const overrides = new Map<number, ReadOverride>();
  const set = (id: number, value: ReadOverride) => {
    if (value === null) overrides.delete(id);
    else overrides.set(id, value);
  };
  for (const op of ops) {
    if (op.kind === 'read') set(op.id, overrideForMarkRead(op.id, watermark));
    else if (op.kind === 'unread') set(op.id, overrideForMarkUnread(op.id, watermark));
    else {
      watermark = watermarkForMarkAllRead(watermark, op.upTo);
      for (const id of [...overrides.keys()]) if (id <= op.upTo) overrides.delete(id);
    }
  }
  return { watermark, overrides };
}

describe('sparse read state', () => {
  it('always agrees with the one-row-per-entry model', async () => {
    await fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const expected = naive(ops);
        const { watermark, overrides } = sparse(ops);
        for (let id = 1; id <= MAX_ID; id++) {
          expect(isRead(id, watermark, overrides.get(id) ?? null)).toBe(expected.has(id));
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('never stores a redundant exception', async () => {
    await fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const { watermark, overrides } = sparse(ops);
        for (const [id, value] of overrides) {
          // An exception only exists where it differs from what the watermark says.
          expect(value).not.toBe(id <= watermark);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('keeps exceptions bounded by the entries touched individually', async () => {
    await fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const touched = new Set(ops.flatMap((op) => (op.kind === 'markAllRead' ? [] : [op.id])));
        expect(sparse(ops).overrides.size).toBeLessThanOrEqual(touched.size);
      }),
    );
  });
});

describe('regressions', () => {
  it('marking an older range read keeps a newer unread exception', () => {
    // Shrunk counterexample from the property test.
    const ops: Op[] = [
      { kind: 'markAllRead', upTo: 1 },
      { kind: 'unread', id: 1 },
      { kind: 'markAllRead', upTo: 0 },
    ];
    const { watermark, overrides } = sparse(ops);
    expect(isRead(1, watermark, overrides.get(1) ?? null)).toBe(false);
  });
});

describe('watermarkForMarkAllRead', () => {
  it('only moves forward', () => {
    expect(watermarkForMarkAllRead(10, 5)).toBe(10);
    expect(watermarkForMarkAllRead(10, 20)).toBe(20);
  });
});
