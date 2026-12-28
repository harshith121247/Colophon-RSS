import { publicAddressesOnly, type AddressPolicy } from '../ip-policy';
import type { Resolver } from '../fetcher';

/**
 * Test-only policy: allows exactly 127.0.0.1 (where the fixture server listens) and
 * otherwise applies the production policy, so 127.0.0.2, 10.x, 169.254.169.254 and the
 * rest stay blocked. Lint forbids importing this from production code.
 */
export const allowFixtureServer: AddressPolicy = (address) =>
  address === '127.0.0.1' || publicAddressesOnly(address);

/**
 * A resolver backed by a fixed table, so tests never use real DNS. A host may map to a
 * function to simulate answers that change between calls (DNS rebinding).
 */
export function fakeResolver(table: Record<string, string[] | (() => string[])>): Resolver {
  return (hostname) => {
    const entry = table[hostname];
    if (!entry) {
      const err = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: 'ENOTFOUND',
      });
      return Promise.reject(err);
    }
    const addresses = typeof entry === 'function' ? entry() : entry;
    return Promise.resolve(
      addresses.map((address) => ({
        address,
        family: address.includes(':') ? (6 as const) : (4 as const),
      })),
    );
  };
}
