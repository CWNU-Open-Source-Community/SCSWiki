import { fetch, ProxyAgent, Response, type RequestInit } from 'undici';

const providers = new Set([
  'github.com',
  'api.github.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
]);
const maxBytes = 256 * 1024;

export class ProviderUnreachable extends Error {}

// Restrict the optional dispatcher to OAuth requests, including the Google JWKS.
// Buffer under a fixed byte ceiling so the deadline also covers response bodies.
export async function oauthFetch(url: string, init: RequestInit & { proxy?: string } = {}) {
  const target = new URL(url);
  if (
    target.protocol !== 'https:' ||
    target.port ||
    target.username ||
    target.password ||
    !providers.has(target.hostname)
  ) {
    throw new Error('Invalid OAuth host');
  }
  const { proxy, ...options } = init;
  let dispatcher: ProxyAgent | undefined;
  try {
    if (proxy) dispatcher = new ProxyAgent(proxy);
    const response = await fetch(target, {
      ...options,
      dispatcher,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.body) return response;
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const part of response.body) {
      bytes += part.byteLength;
      if (bytes > maxBytes) throw new ProviderUnreachable();
      parts.push(part);
    }
    return new Response(Buffer.concat(parts), {
      status: response.status,
      headers: response.headers,
    });
  } catch {
    // Never include provider errors, the proxy URL, or an authorization header in logs.
    throw new ProviderUnreachable();
  } finally {
    if (dispatcher) void dispatcher.destroy().catch(() => {});
  }
}

export async function oauthJson(
  url: string,
  init: RequestInit & { proxy?: string },
): Promise<unknown> {
  const response = await oauthFetch(url, init);
  if (!response.ok) throw new Error('OAuth exchange failed');
  return response.json();
}
