import { seededRandom } from '@colophon/testing';
import { describe, expect, it } from 'vitest';
import { generateFarm, politenessViolations, type FetchVisit } from './simulation';

const politeness = {
  domain: { capacity: 3, refillPerSecond: 1 / 5 },
  sharedHost: { capacity: 10, refillPerSecond: 2 },
  perSiteConcurrency: 2,
  holdMs: 60_000,
  busyRetryMs: 2_000,
};
const visit = (
  atMs: number,
  site = 'example.com',
  tier: FetchVisit['tier'] = 'domain',
): FetchVisit => ({
  site,
  tier,
  atMs,
});

describe('politenessViolations (the farm referee)', () => {
  it('catches a fourth visit inside a three-visit burst', () => {
    expect(politenessViolations([visit(0), visit(0), visit(0), visit(0)], politeness)).toHaveLength(
      1,
    );
  });

  it('allows visits that respect the refill rate', () => {
    const steady = [visit(0), visit(0), visit(0), visit(5000), visit(10_000), visit(15_000)];
    expect(politenessViolations(steady, politeness)).toEqual([]);
    expect(politenessViolations([...steady, visit(16_000)], politeness)).toHaveLength(1);
  });

  it('keeps sites and tiers separate', () => {
    const visits = [visit(0, 'a.com'), visit(0, 'a.com'), visit(0, 'a.com'), visit(0, 'b.com')];
    expect(politenessViolations(visits, politeness)).toEqual([]);
    const shared = Array.from({ length: 10 }, () => visit(0, 'substack.com', 'shared-host'));
    expect(politenessViolations(shared, politeness)).toEqual([]);
    expect(
      politenessViolations([...shared, visit(0, 'substack.com', 'shared-host')], politeness),
    ).toHaveLength(1);
  });
});

describe('generateFarm', () => {
  it('is deterministic and has the intended mix of hosts and behaviors', () => {
    const a = generateFarm(5000, seededRandom(1));
    expect(generateFarm(5000, seededRandom(1))).toEqual(a);
    const shared = a.filter((f) =>
      /\.(substack|medium|blogspot|blogger|wordpress|feedburner|feedblitz|tumblr)\.com\//.test(
        f.url,
      ),
    );
    expect(shared.length / a.length).toBeGreaterThan(0.3);
    expect(a.some((f) => f.behavior === 'gone')).toBe(true);
    expect(a.some((f) => f.behavior === 'down')).toBe(true);
    for (const f of a) {
      expect(f.meanGapSeconds).toBeGreaterThanOrEqual(1200);
      expect(f.meanGapSeconds).toBeLessThanOrEqual(864_000);
    }
  });
});
