import { AsyncLocalStorage } from 'node:async_hooks';

// Tracks cache outcome of the outermost domain call within a single request/tool execution
const cacheTraceStorage = new AsyncLocalStorage();

export function runWithCacheTrace(fn) {
  const trace = { statuses: [], hits: 0, staleHits: 0, misses: 0 };
  return cacheTraceStorage.run(trace, async () => {
    const result = await fn();
    return { result, trace };
  });
}

function recordTrace(status) {
  const trace = cacheTraceStorage.getStore();
  if (!trace) return;
  trace.statuses.push(status);
  if (status === 'HIT') trace.hits += 1;
  else if (status === 'STALE') trace.staleHits += 1;
  else if (status === 'MISS') trace.misses += 1;
}

export function summarizeTrace(trace) {
  if (!trace || trace.statuses.length === 0) return 'BYPASS';
  if (trace.misses === 0 && trace.staleHits === 0) return 'HIT';
  if (trace.misses === 0 && trace.staleHits > 0) return 'STALE';
  if (trace.hits > 0 || trace.staleHits > 0) return 'PARTIAL';
  return 'MISS';
}

const DEFAULT_MAX_BYTES = 40 * 1024 * 1024; // 40 MB memory budget
const DEFAULT_MAX_ENTRIES = 500;

export class PerformanceCache {
  constructor({ maxBytes = DEFAULT_MAX_BYTES, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.inflight = new Map();
    this.revalidating = new Set();
    this.totalBytes = 0;
    this.stats = {
      hits: 0,
      staleHits: 0,
      misses: 0,
      coalesced: 0,
      evictions: 0,
    };
  }

  _estimateBytes(value) {
    try {
      if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
      if (Buffer.isBuffer(value)) return value.length;
      return Buffer.byteLength(JSON.stringify(value) || '', 'utf8');
    } catch {
      return 1024;
    }
  }

  _touch(key, entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  _evictIfNeeded() {
    while (
      (this.totalBytes > this.maxBytes || this.entries.size > this.maxEntries) &&
      this.entries.size > 0
    ) {
      const oldestKey = this.entries.keys().next().value;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.sizeBytes);
        this.stats.evictions += 1;
      }
    }
  }

  set(key, value, { ttlMs = 120_000, staleMs = 600_000 } = {}) {
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.sizeBytes);
      this.entries.delete(key);
    }
    const sizeBytes = this._estimateBytes(value);
    // Do not cache individual payloads larger than half the cache budget
    if (sizeBytes > this.maxBytes * 0.5) {
      return value;
    }
    const entry = {
      key,
      value,
      createdAt: now,
      freshUntil: now + ttlMs,
      staleUntil: now + ttlMs + staleMs,
      sizeBytes,
      hitCount: existing ? existing.hitCount : 0,
    };
    this.entries.set(key, entry);
    this.totalBytes += sizeBytes;
    this._evictIfNeeded();
    return value;
  }

  /**
   * Singleflight deduplication + TTL + Stale-While-Revalidate
   */
  async getOrFetch(key, fetcher, { ttlMs = 120_000, staleMs = 600_000, bypass = false } = {}) {
    if (bypass) {
      recordTrace('MISS');
      return this._coalesce(key, async () => {
        const val = await fetcher();
        this.set(key, val, { ttlMs, staleMs });
        return val;
      });
    }

    const now = Date.now();
    const entry = this.entries.get(key);

    if (entry && now <= entry.freshUntil) {
      entry.hitCount += 1;
      this._touch(key, entry);
      this.stats.hits += 1;
      recordTrace('HIT');
      return entry.value;
    }

    if (entry && now <= entry.staleUntil) {
      entry.hitCount += 1;
      this._touch(key, entry);
      this.stats.staleHits += 1;
      recordTrace('STALE');
      if (!this.revalidating.has(key)) {
        this.revalidating.add(key);
        Promise.resolve()
          .then(() => this._coalesce(key, async () => {
            const fresh = await fetcher();
            this.set(key, fresh, { ttlMs, staleMs });
            return fresh;
          }))
          .catch(() => {})
          .finally(() => {
            this.revalidating.delete(key);
          });
      }
      return entry.value;
    }

    this.stats.misses += 1;
    recordTrace('MISS');
    return this._coalesce(key, async () => {
      const fresh = await fetcher();
      this.set(key, fresh, { ttlMs, staleMs });
      return fresh;
    });
  }

  _coalesce(key, fn) {
    const existing = this.inflight.get(key);
    if (existing) {
      this.stats.coalesced += 1;
      return existing;
    }
    const p = Promise.resolve()
      .then(fn)
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, p);
    return p;
  }

  clear(prefix = '') {
    if (!prefix) {
      const removed = this.entries.size;
      this.entries.clear();
      this.totalBytes = 0;
      return removed;
    }
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
        this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes);
        removed += 1;
      }
    }
    return removed;
  }

  snapshot() {
    const now = Date.now();
    const totalLookups = this.stats.hits + this.stats.staleHits + this.stats.misses;
    const hitRatePct = totalLookups > 0
      ? Math.round(((this.stats.hits + this.stats.staleHits) / totalLookups) * 1000) / 10
      : 0;

    const items = [];
    for (const entry of this.entries.values()) {
      const state = now <= entry.freshUntil ? 'FRESH' : now <= entry.staleUntil ? 'STALE' : 'EXPIRED';
      items.push({
        key: entry.key,
        state,
        sizeBytes: entry.sizeBytes,
        hitCount: entry.hitCount,
        ageMs: now - entry.createdAt,
        ttlRemainingMs: Math.max(0, entry.freshUntil - now),
      });
    }
    items.sort((a, b) => b.hitCount - a.hitCount || a.ageMs - b.ageMs);

    return {
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      maxBytes: this.maxBytes,
      hits: this.stats.hits,
      staleHits: this.stats.staleHits,
      misses: this.stats.misses,
      coalesced: this.stats.coalesced,
      evictions: this.stats.evictions,
      hitRatePct,
      items: items.slice(0, 60),
    };
  }
}

export const classroomCache = new PerformanceCache();

/**
 * Bounded concurrency pool to prevent Google API 429 spikes
 */
export async function mapPool(items, concurrency, mapper) {
  const list = Array.from(items || []);
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= list.length) break;
      try {
        const value = await mapper(list[idx], idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
