import { BlockList, isIP } from 'node:net';

export const loopbacks = ['127.0.0.1', '::1'];

export function trustedAddress(proxies: readonly string[] = loopbacks) {
  const block = new BlockList();
  for (const item of proxies) {
    const [address, bits, ...rest] = item.split('/');
    const family = isIP(address);
    if (rest.length || !family) continue;
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) block.addAddress(address, type);
    else if (/^\d+$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128))
      block.addSubnet(address, Number(bits), type);
  }
  return (address: string) =>
    Boolean(isIP(address)) && block.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}

export function resolveClientIp(
  remoteAddress: string | undefined,
  xForwardedFor: string | string[] | undefined,
  trustedProxies: readonly string[] = loopbacks,
) {
  let ip = remoteAddress ?? 'unknown';
  if (!xForwardedFor) return ip;
  const trust = trustedAddress(trustedProxies);
  const chain = Array.isArray(xForwardedFor) ? xForwardedFor.join(',') : xForwardedFor;
  for (const address of chain.split(',').reverse()) {
    if (!trust(ip)) break;
    const next = address.trim();
    if (!isIP(next)) break;
    ip = next;
  }
  return ip;
}
