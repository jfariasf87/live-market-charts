// Client addresses as limits and checks read them, and the key every per-visitor limit counts by
// (F3): one per network a visitor holds, not per address.
// An IPv4 address is one visitor's (or one NAT's) as it is; an IPv4 address written as IPv6
// (`::ffff:203.0.113.7`, what a dual-stack socket reports) is that IPv4 address; any other IPv6
// address counts as its /64, the network a home or a phone is given (2^64 addresses each), so a
// visitor cannot multiply a limit by changing the low bits of their address. Anything that is not
// an address (a test's name) is its own key.
import { isIPv4, isIPv6 } from 'node:net';

/** The 16-bit groups of one side of `::`, an embedded IPv4 address as its two groups. */
function groupsOf(part: string): number[] {
  if (part === '') return [];
  const groups: number[] = [];
  for (const piece of part.split(':')) {
    if (piece.includes('.')) {
      const [a = 0, b = 0, c = 0, d = 0] = piece.split('.').map(Number);
      groups.push(a * 256 + b, c * 256 + d);
    } else {
      groups.push(Number.parseInt(piece, 16));
    }
  }
  return groups;
}

/** The eight groups of a valid IPv6 address. */
export function ipv6Groups(address: string): number[] {
  const gap = address.indexOf('::');
  if (gap < 0) return groupsOf(address);
  const left = groupsOf(address.slice(0, gap));
  const right = groupsOf(address.slice(gap + 2));
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * `address` without its zone (`fe80::1%eth0`: the server's interface, not the visitor), and an
 * IPv4 address written as IPv6 as that IPv4 address. What is not an address stays as it is.
 */
export function bareAddress(address: string): string {
  const zone = address.indexOf('%');
  const bare = zone < 0 ? address : address.slice(0, zone);
  if (isIPv4(bare)) return bare;
  if (!isIPv6(bare)) return address;
  const groups = ipv6Groups(bare);
  const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (!mapped) return bare;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/** The limit key of the visitor at `address` (`request.ip`). */
export function limitKey(address: string): string {
  const bare = bareAddress(address);
  if (!isIPv6(bare)) return bare;
  return `${ipv6Groups(bare)
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
}
