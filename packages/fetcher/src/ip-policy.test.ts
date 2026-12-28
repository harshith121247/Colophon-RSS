import { describe, expect, it } from 'vitest';
import { publicAddressesOnly } from './ip-policy';
import { allowFixtureServer } from './testing';

describe('publicAddressesOnly', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254', // cloud metadata
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.7',
    '203.0.113.9',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '[::1]',
    'fe80::1',
    'fe80::1%eth0',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1', // IPv4-mapped loopback
    '::ffff:7f00:1', // the same, in hex
    '::ffff:169.254.169.254',
    '::ffff:a00:1', // 10.0.0.1
    '64:ff9b::7f00:1', // NAT64-wrapped 127.0.0.1
    '2002:7f00:1::', // 6to4-wrapped 127.0.0.1
    '2001:0:4136:e378::1', // Teredo
    '2001:db8::1',
    'not-an-ip',
    '',
  ])('refuses %s', (address) => {
    expect(publicAddressesOnly(address)).toBe(false);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows public address %s', (address) => {
    expect(publicAddressesOnly(address)).toBe(true);
  });
});

describe('allowFixtureServer (test-only)', () => {
  it('allows exactly 127.0.0.1 and keeps every other internal range blocked', () => {
    expect(allowFixtureServer('127.0.0.1')).toBe(true);
    for (const address of ['127.0.0.2', '10.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1']) {
      expect(allowFixtureServer(address)).toBe(false);
    }
  });
});
