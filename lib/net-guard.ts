import dns from "node:dns";
import net from "node:net";

const blocked = new net.BlockList();

const v4Ranges: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const v6Ranges: Array<[string, number]> = [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

for (const [addr, prefix] of v4Ranges) blocked.addSubnet(addr, prefix, "ipv4");
for (const [addr, prefix] of v6Ranges) blocked.addSubnet(addr, prefix, "ipv6");

const blockedHostnames = new Set(["localhost", "metadata.google.internal", "metadata"]);

function internalAllowlist(): Set<string> {
  return new Set(
    (process.env.INTERNAL_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAllowlistedHost(host: string): boolean {
  return internalAllowlist().has(normalizeHost(host));
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

export function isBlockedAddress(address: string): boolean {
  const addr = normalizeHost(address);
  const family = net.isIP(addr);
  if (family === 4) return blocked.check(addr, "ipv4");
  if (family === 6) {
    const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return blocked.check(mapped[1], "ipv4");
    return blocked.check(addr, "ipv6");
  }
  return false;
}

export function isBlockedHostname(host: string): boolean {
  const h = normalizeHost(host);
  if (isAllowlistedHost(h)) return false;
  if (blockedHostnames.has(h) || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) {
    return true;
  }
  return isBlockedAddress(h);
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

export function guardedLookup(hostname: string, options: dns.LookupOptions | number | LookupCallback, callback?: LookupCallback): void {
  const cb = (typeof options === "function" ? options : callback) as LookupCallback;
  const opts: dns.LookupOptions = typeof options === "object" && options !== null ? options : {};
  const allowInternal = isAllowlistedHost(hostname);

  if (!allowInternal && isBlockedHostname(hostname)) {
    cb(blockedError(hostname), "", 4);
    return;
  }

  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) {
      cb(err, "", 4);
      return;
    }
    if (!allowInternal && addresses.some((a) => isBlockedAddress(a.address))) {
      cb(blockedError(hostname), "", 4);
      return;
    }
    if (opts.all) {
      cb(null, addresses);
      return;
    }
    const first = addresses[0];
    if (!first) {
      cb(Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" }), "", 4);
      return;
    }
    cb(null, first.address, first.family);
  });
}

function blockedError(host: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Connections to private or internal addresses are not allowed (${host})`), {
    code: "EBLOCKED",
  });
}
