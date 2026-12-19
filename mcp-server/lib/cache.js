import { AsyncLocalStorage } from 'node:async_hooks';
import { getKvNamespace, waitUntil } from './runtime.js';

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
  if (status === 'HIT' || status === 'L2-HIT') trace.hits += 1;
  else if (status === 'STALE') trace.staleHits += 1;
  else if (status === 'MISS') trace.misses += 1;
}

export function summarizeTrace(trace) {
  if (!trace || trace.statuses.length === 0) return 'BYPASS';
  if (trace.misses === 0 && trace.staleHits === 0) {
    return trace.statuses.every((s) => s === 'L2-HIT') ? 'L2-HIT' : 'HIT';
  }
  if (trace.misses === 0 && trace.staleHits > 0) return 'STALE';
  if (trace.hits > 0 || trace.staleHits > 0) return 'PARTIAL';
  return 'MISS';
}

const DEFAULT_MAX_BYTES = 24 * 1024 * 1024; // 24 MB L1 budget (safe inside Cloudflare 128 MB isolates)
const DEFAULT_MAX_ENTRIES = 500;
const KV_CACHE_PREFIX = 'cache:v1:';
const KV_MAX_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MB cap per KV entry for fast reads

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
      l2Hits: 0,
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

  set(key, value, { ttlMs = 120_000, staleMs = 600_000, skipKv = false } = {}) {
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.sizeBytes);
      this.entries.delete(key);
    }
    const sizeBytes = this._estimateBytes(value);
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

    if (!skipKv && sizeBytes <= KV_MAX_ENTRY_BYTES) {
      const kv = getKvNamespace();
      if (kv) {
        const expirationTtl = Math.max(60, Math.ceil((ttlMs + staleMs) / 1000));
        const envelope = JSON.stringify({
          createdAt: entry.createdAt,
          freshUntil: entry.freshUntil,
          staleUntil: entry.staleUntil,
          value,
        });
        waitUntil(kv.put(`${KV_CACHE_PREFIX}${key}`, envelope, { expirationTtl }));
      }
    }
    return value;
  }

  async _readKv(key) {
    const kv = getKvNamespace();
    if (!kv) return null;
    try {
      const raw = await kv.get(`${KV_CACHE_PREFIX}${key}`, 'text');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.freshUntil !== 'number' || typeof parsed.staleUntil !== 'number') {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  _revalidateInBackground(key, fetcher, ttlMs, staleMs) {
    if (this.revalidating.has(key)) return;
    this.revalidating.add(key);
    const task = this._coalesce(key, async () => {
      const fresh = await fetcher();
      this.set(key, fresh, { ttlMs, staleMs });
      return fresh;
    })
      .catch(() => {})
      .finally(() => {
        this.revalidating.delete(key);
      });
    waitUntil(task);
  }

  /**
   * Two-tier L1 (isolate memory) + L2 (optional Cloudflare KV) cache with
   * singleflight request coalescing and Stale-While-Revalidate (SWR).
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
      this._revalidateInBackground(key, fetcher, ttlMs, staleMs);
      return entry.value;
    }

    // L2 lookup on Cloudflare KV when isolate memory misses
    const kvEntry = await this._readKv(key);
    if (kvEntry && now <= kvEntry.staleUntil) {
      const remainFresh = Math.max(0, kvEntry.freshUntil - now);
      const remainStale = Math.max(0, kvEntry.staleUntil - kvEntry.freshUntil);
      this.set(key, kvEntry.value, { ttlMs: remainFresh, staleMs: remainStale, skipKv: true });
      if (now <= kvEntry.freshUntil) {
        this.stats.l2Hits += 1;
        this.stats.hits += 1;
        recordTrace('L2-HIT');
        return kvEntry.value;
      }
      this.stats.staleHits += 1;
      recordTrace('STALE');
      this._revalidateInBackground(key, fetcher, ttlMs, staleMs);
      return kvEntry.value;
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
    let removed = 0;
    const keysToDelete = [];
    if (!prefix) {
      removed = this.entries.size;
      for (const k of this.entries.keys()) keysToDelete.push(k);
      this.entries.clear();
      this.totalBytes = 0;
    } else {
      for (const [k, entry] of this.entries.entries()) {
        if (k.startsWith(prefix)) {
          this.entries.delete(k);
          keysToDelete.push(k);
          this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes);
          removed += 1;
        }
      }
    }

    const kv = getKvNamespace();
    if (kv && typeof kv.delete === 'function') {
      if (keysToDelete.length > 0) {
        waitUntil(Promise.allSettled(keysToDelete.map((k) => kv.delete(`${KV_CACHE_PREFIX}${k}`))));
      } else if (typeof kv.list === 'function') {
        waitUntil(
          kv
            .list({ prefix: `${KV_CACHE_PREFIX}${prefix}` })
            .then((res) => Promise.allSettled((res.keys || []).map((item) => kv.delete(item.name))))
            .catch(() => {})
        );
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
      l2Hits: this.stats.l2Hits,
      l2Enabled: Boolean(getKvNamespace()),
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
 * Bounded concurrency pool to prevent upstream API 429 spikes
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
