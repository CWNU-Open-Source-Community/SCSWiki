import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { fail } from '../http/errors';

const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [ip, bits] = cidr.split('/');
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
export function publicAddress(address: string) {
  const family = isIP(address);
  // Accept global IPv6 unicast only. This also excludes IPv4-mapped, NAT64 and local ranges.
  if (family === 6) return /^[23]/.test(address) && !blocked.check(address, 'ipv6');
  return family === 4 && !blocked.check(address, 'ipv4');
}
async function destination(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.hostname.endsWith('.local')
    )
      fail('webhook_url_not_allowed');
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    let timer: NodeJS.Timeout | undefined;
    try {
      const addresses = await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(reject, 2000);
        }),
      ]);
      if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
        fail('webhook_url_not_allowed');
      return { url, pinned: addresses[0] };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    fail('webhook_url_not_allowed');
  }
}
export async function assertPublicUrl(raw: string): Promise<void> {
  await destination(raw);
}
export async function sendWebhook(
  raw: string,
  headers: Record<string, string>,
  body: string,
): Promise<boolean> {
  const signal = AbortSignal.timeout(5000);
  const { url, pinned } = await destination(raw);
  // Avoid pooled connections across DNS changes. The original hostname remains the TLS SNI.
  return new Promise((resolve) => {
    const req = request(
      url,
      {
        method: 'POST',
        agent: false,
        headers,
        signal,
        family: pinned.family,
        lookup: (_host, _options, done) => done(null, pinned.address, pinned.family),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        resolve(status >= 200 && status < 300);
        res.destroy();
      },
    );
    req.once('error', () => resolve(false));
    req.end(body);
  });
}
