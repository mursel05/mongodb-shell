interface Bucket {
  tokens: number;
  updatedAt: number;
}

interface Limiter {
  buckets: Map<string, Bucket>;
  capacity: number;
  refillPerMs: number;
}

const store = globalThis as typeof globalThis & { __rateLimiters?: Map<string, Limiter> };
store.__rateLimiters ??= new Map();

function limiter(name: string, capacity: number, perMinute: number): Limiter {
  let l = store.__rateLimiters!.get(name);
  if (!l) {
    l = { buckets: new Map(), capacity, refillPerMs: perMinute / 60_000 };
    store.__rateLimiters!.set(name, l);
  }
  return l;
}

export function consume(name: string, key: string, capacity: number, perMinute: number): boolean {
  const l = limiter(name, capacity, perMinute);
  const now = Date.now();
  const bucket = l.buckets.get(key) ?? { tokens: l.capacity, updatedAt: now };
  bucket.tokens = Math.min(l.capacity, bucket.tokens + (now - bucket.updatedAt) * l.refillPerMs);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) {
    l.buckets.set(key, bucket);
    return false;
  }
  bucket.tokens -= 1;
  l.buckets.set(key, bucket);
  if (l.buckets.size > 10_000) {
    for (const [k, b] of l.buckets) if (b.tokens >= l.capacity) l.buckets.delete(k);
  }
  return true;
}

export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return headers.get("x-real-ip") ?? "unknown";
}
