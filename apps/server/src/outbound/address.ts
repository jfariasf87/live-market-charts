// Which addresses are on the public internet (S3). A request the server makes for someone (a
// webhook, a push message) goes only to these unless the operator allows more: the rest are this
// computer, its networks, and a cloud's metadata service.
import { BlockList, isIP } from 'node:net';
import { bareAddress, ipv6Groups } from '../http/address.ts';

/** IPv4 that is not the public internet (IANA's special-purpose registry). */
const SPECIAL_IPV4 = [
  ['0.0.0.0', 8], // this host
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier NAT, and Tailscale's addresses
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local: cloud metadata
  ['172.16.0.0', 12], // private, Docker's networks among them
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relays
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 3], // multicast, reserved and broadcast
] as const;

/** The public part of IPv6, and what inside it is not. */
const PUBLIC_IPV6 = ['2000::', 3] as const;
const SPECIAL_IPV6 = [
  ['2001::', 23], // protocol assignments: Teredo, ORCHID, benchmarking
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: an IPv4 address inside
  ['3fff::', 20], // documentation
] as const;

/** An IPv4 address written as IPv6 for a network that has only IPv6. */
const NAT64 = ['64:ff9b::', 96] as const;

function listOf(
  family: 'ipv4' | 'ipv6',
  subnets: readonly (readonly [string, number])[],
): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, family);
  return list;
}

const specialV4 = listOf('ipv4', SPECIAL_IPV4);
const publicV6 = listOf('ipv6', [PUBLIC_IPV6]);
const specialV6 = listOf('ipv6', SPECIAL_IPV6);
const nat64 = listOf('ipv6', [NAT64]);

/** Whether `address` is an address on the public internet. What is not an address is not. */
export function isPublicAddress(address: string): boolean {
  const bare = bareAddress(address);
  const family = isIP(bare);
  if (family === 4) return !specialV4.check(bare, 'ipv4');
  if (family !== 6) return false;
  if (nat64.check(bare, 'ipv6')) {
    const [high = 0, low = 0] = ipv6Groups(bare).slice(6);
    return isPublicAddress(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  return publicV6.check(bare, 'ipv6') && !specialV6.check(bare, 'ipv6');
}

/** One entry of `MD_WEBHOOK_PRIVATE_ADDRESSES`: an address, or a network as `address/prefix`. */
interface Network {
  readonly address: string;
  readonly prefix: number;
  readonly family: 'ipv4' | 'ipv6';
}

function parseNetwork(text: string): Network | undefined {
  const [address = '', prefixText, ...rest] = text.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return undefined;
  const bits = version === 4 ? 32 : 128;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return undefined;
  const prefix = prefixText === undefined ? bits : Number(prefixText);
  if (prefix > bits) return undefined;
  return { address, prefix, family: version === 4 ? 'ipv4' : 'ipv6' };
}

/** Whether `text` is an address or a network that `createAddressFilter` reads. */
export function isNetwork(text: string): boolean {
  return parseNetwork(text) !== undefined;
}

/** Answers whether a request may go to an address: a public one, or one in `allowed`. */
export function createAddressFilter(allowed: readonly string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const text of allowed) {
    const network = parseNetwork(text);
    if (network !== undefined) list.addSubnet(network.address, network.prefix, network.family);
  }
  return (address) => {
    if (isPublicAddress(address)) return true;
    const bare = bareAddress(address);
    const family = isIP(bare);
    return family !== 0 && list.check(bare, family === 4 ? 'ipv4' : 'ipv6');
  };
}
