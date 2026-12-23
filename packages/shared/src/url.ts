// ============================================================================
// Best-effort guard for user-supplied remote media URLs (URL import / yt-dlp).
// Blocks obvious SSRF targets (loopback, private ranges, link-local, internal
// TLDs). ponytail: literal/IP checks only — DNS-rebinding is not resolved here;
// upgrade to a post-DNS check via `dns.lookup` if this ever serves multi-tenant.
// ============================================================================

export interface RemoteUrlCheck {
  ok: boolean;
  reason?: string;
  url?: URL;
}

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  '169.254.169.254',
]);

const BLOCKED_SUFFIXES = ['.local', '.internal', '.lan', '.home.arpa'];

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

export function checkRemoteMediaUrl(raw: string): RemoteUrlCheck {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'URL tidak valid.' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'Hanya URL http/https yang didukung.' };
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (!host.includes('.') && !host.includes(':')) {
    return { ok: false, reason: 'Host URL tidak valid.' };
  }
  if (BLOCKED_HOSTS.has(host)) {
    return { ok: false, reason: 'Host tujuan tidak diizinkan.' };
  }
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: 'Host jaringan internal tidak diizinkan.' };
  }
  if (isPrivateIPv4(host)) {
    return { ok: false, reason: 'Alamat IP privat tidak diizinkan.' };
  }
  if (
    host === '::1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return { ok: false, reason: 'Alamat IPv6 privat tidak diizinkan.' };
  }

  return { ok: true, url };
}
