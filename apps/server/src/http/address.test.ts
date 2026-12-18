// The key limits count a client by: an IPv4 address, or an IPv6 network.
import { describe, expect, it } from 'vitest';
import { limitKey } from './address.ts';

describe('the limit key', () => {
  it('keeps an IPv4 address as it is', () => {
    expect(limitKey('203.0.113.7')).toBe('203.0.113.7');
    expect(limitKey('10.0.0.1')).toBe('10.0.0.1');
  });

  it('unwraps an IPv4 address written as IPv6', () => {
    expect(limitKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(limitKey('::FFFF:cb00:7107')).toBe('203.0.113.7');
    expect(limitKey('0:0:0:0:0:ffff:10.0.0.1')).toBe('10.0.0.1');
    // A zone names the server's interface: never part of the key.
    expect(limitKey('::ffff:10.0.0.1%eth0')).toBe('10.0.0.1');
  });

  it('counts an IPv6 address as its /64, however it is written', () => {
    const network = '2001:db8:85a3:8d3::/64';
    for (const address of [
      '2001:db8:85a3:8d3:1319:8a2e:370:7348',
      '2001:0DB8:85A3:08D3:ffff:ffff:ffff:ffff',
      '2001:db8:85a3:8d3::1',
      '2001:db8:85a3:8d3::',
      '2001:db8:85a3:8d3::7%eth0',
    ]) {
      expect(limitKey(address), address).toBe(network);
    }
    expect(limitKey('2001:db8:85a3:8d4::1')).toBe('2001:db8:85a3:8d4::/64');
    expect(limitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(limitKey('::1')).toBe('0:0:0:0::/64');
    // Not the mapped prefix: an IPv6 network like any other.
    expect(limitKey('::fffe:203.0.113.7')).toBe('0:0:0:0::/64');
    expect(limitKey('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
  });

  it('keeps what is not an address as it is', () => {
    expect(limitKey('session-1')).toBe('session-1');
    expect(limitKey('')).toBe('');
  });
});
