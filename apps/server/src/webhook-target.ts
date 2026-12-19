// Where a webhook may be sent. Only public addresses, unless the operator named
// the host; the address is checked at the connection, so a DNS answer cannot change
// between the check and the use.
import { lookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const list = (family: 'ipv4' | 'ipv6', ranges: [string, number][]) => {
  const blocked = new BlockList();
  for (const [address, prefix] of ranges) blocked.addSubnet(address, prefix, family);
  return blocked;
};

// Never, even for a named host: unspecified, link-local (cloud metadata), multicast, reserved.
const never4 = list('ipv4', [['0.0.0.0', 8], ['169.254.0.0', 16], ['100.100.100.200', 32], ['224.0.0.0', 4], ['240.0.0.0', 4]]);
const never6 = list('ipv6', [['::', 128], ['fe80::', 10], ['fd00:ec2::254', 128], ['ff00::', 8]]);
// Only for a host that the operator named.
const private4 = list('ipv4', [
  ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
]);
// Mapped, translated and tunnelled forms can lead to a private IPv4 address.
const private6 = list('ipv6', [
  ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7],
]);

export class BlockedTarget extends Error {
  readonly code = 'BLOCKED_TARGET';
}

export function addressAllowed(address: string, named: boolean) {
  const family = isIP(address);
  if (family === 0) return false;
  const [never, internal] = family === 4 ? [never4, private4] : [never6, private6];
  const type = family === 4 ? 'ipv4' : 'ipv6';
  return !never.check(address, type) && (named || !internal.check(address, type));
}

/** Host names, comma separated, that may resolve to private addresses and use plain HTTP. */
export const readNamedHosts = (value: string | undefined) =>
  new Set((value ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));

export const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '').toLowerCase();

/** Why this address cannot receive webhooks, or null. Resolved addresses are checked at each delivery. */
export function urlProblem(value: string, named: Set<string>): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  const host = hostOf(url);
  const trusted = named.has(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && trusted)) return 'must use https';
  if (url.username || url.password) return 'must not carry credentials';
  if (url.hash) return 'must not carry a fragment';
  if (isIP(host) && !addressAllowed(host, trusted)) return 'is not a public address';
  if (!trusted && (host === 'localhost' || host.endsWith('.localhost'))) return 'is not a public address';
  return null;
}

/** A resolver for the connection: it refuses the whole answer if one address is not allowed. */
export function guardedLookup(named: Set<string>, resolve: typeof lookup = lookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      const fail = (reason: NodeJS.ErrnoException) => callback(reason, '', 4);
      if (error) return fail(error);
      const found = addresses as LookupAddress[];
      const trusted = named.has(hostname.toLowerCase());
      if (found.length === 0 || !found.every((item) => addressAllowed(item.address, trusted))) {
        return fail(new BlockedTarget('The address of the host is not allowed'));
      }
      if (options.all) return (callback as unknown as (error: null, list: LookupAddress[]) => void)(null, found);
      return callback(null, found[0]!.address, found[0]!.family);
    });
  };
}
