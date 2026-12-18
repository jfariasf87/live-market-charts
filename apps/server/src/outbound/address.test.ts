// Which addresses are public, in every way they are written, and the networks an operator allows.
import { describe, expect, it } from 'vitest';
import { createAddressFilter, isNetwork, isPublicAddress } from './address.ts';

describe('public addresses', () => {
  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '9.255.255.255',
    '11.0.0.0',
    '100.63.255.255',
    '100.128.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '192.167.255.255',
    '192.169.0.0',
    '223.255.255.255',
    '::ffff:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '2a00:1450:4001::1',
  ])('%s is', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.255.255',
    '169.254.169.254',
    '172.16.0.1',
    '172.17.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::FFFF:10.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b:1::1',
    '100::1',
    '2001::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '3fff::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%eth0',
    'fec0::1',
    'ff02::1',
    'localhost',
    '',
  ])('%s is not', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe('the operator’s networks', () => {
  it('reads addresses and networks of both families, and nothing else', () => {
    for (const text of ['127.0.0.1', '10.0.0.0/8', '0.0.0.0/0', '::1', 'fd00::/8', 'fd00::1/128']) {
      expect(isNetwork(text), text).toBe(true);
    }
    for (const text of [
      '',
      'localhost',
      '10.0.0',
      '10.0.0.0/',
      '10.0.0.0/33',
      '10.0.0.0/-1',
      '10.0.0.0/8/8',
      '10.0.0.0/a',
      'fd00::/129',
    ]) {
      expect(isNetwork(text), text).toBe(false);
    }
  });

  it('opens what they hold and no more; public addresses need no entry', () => {
    const mayReach = createAddressFilter(['127.0.0.1', '192.168.1.0/24', 'fd00::/16']);
    expect(mayReach('127.0.0.1')).toBe(true);
    expect(mayReach('::ffff:127.0.0.1')).toBe(true);
    expect(mayReach('127.0.0.2')).toBe(false);
    expect(mayReach('192.168.1.200')).toBe(true);
    expect(mayReach('192.168.2.1')).toBe(false);
    expect(mayReach('fd00::5')).toBe(true);
    expect(mayReach('fd01::5')).toBe(false);
    expect(mayReach('8.8.8.8')).toBe(true);
    expect(mayReach('localhost')).toBe(false);
    expect(createAddressFilter([])('127.0.0.1')).toBe(false);
  });
});
