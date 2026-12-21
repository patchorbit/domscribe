/**
 * Request guard for the local relay.
 *
 * The relay exposes source locations, runtime data and an annotation queue
 * that coding agents act on. Binding to loopback does not protect it from web
 * pages open in the developer's browser, so every request (including WebSocket
 * upgrades) must come from this machine or an explicitly allowed origin.
 *
 * @module @domscribe/relay/server/request-guard
 */
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

export interface RequestGuardOptions {
  /** Host the relay is bound to */
  host: string;
  /** Extra browser origins, e.g. `http://myapp.test:3000` */
  allowedOrigins?: readonly string[];
}

export interface RequestGuard {
  /** Whether a browser `Origin` header value may use the relay */
  isAllowedOrigin(origin: string): boolean;
  /** Whether a `Host` header value addresses the relay (blocks DNS rebinding) */
  isAllowedHost(hostHeader: string | undefined): boolean;
}

export function createRequestGuard({
  host,
  allowedOrigins = [],
}: RequestGuardOptions): RequestGuard {
  const origins = new Set(allowedOrigins.map(normalizeOrigin));
  const hostnames = new Set([host.toLowerCase()]);
  for (const origin of origins) {
    const hostname = parseHostname(origin);
    if (hostname) hostnames.add(hostname);
  }

  return {
    isAllowedOrigin(origin) {
      if (origins.has(normalizeOrigin(origin))) return true;
      if (!/^https?:\/\//i.test(origin)) return false;
      const hostname = parseHostname(origin);
      return (
        hostname !== undefined &&
        (isLoopback(hostname) || isOwnAddress(hostname))
      );
    },

    isAllowedHost(hostHeader) {
      if (!hostHeader) return false;
      const hostname = parseHostname(`http://${hostHeader}`);
      return (
        hostname !== undefined &&
        // DNS rebinding needs a DNS name, so IP literals are safe here.
        (isIP(hostname) !== 0 ||
          isLoopback(hostname) ||
          hostnames.has(hostname))
      );
    },
  };
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

/** Lowercased hostname without IPv6 brackets, or undefined when unparsable. */
function parseHostname(url: string): string | undefined {
  try {
    return (
      new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '') || undefined
    );
  } catch {
    return undefined;
  }
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '::1' ||
    // Unspecified addresses, as printed by dev servers bound to all interfaces
    hostname === '0.0.0.0' ||
    hostname === '::' ||
    (isIP(hostname) === 4 && hostname.startsWith('127.'))
  );
}

/** Dev servers are often opened through this machine's own network address. */
function isOwnAddress(hostname: string): boolean {
  return (
    isIP(hostname) !== 0 &&
    Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some(({ address }) => address === hostname),
    )
  );
}
