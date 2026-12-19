import { AsyncLocalStorage } from 'node:async_hooks';

const runtimeStorage = new AsyncLocalStorage();

/**
 * Runs a request inside a Cloudflare Worker execution context so shared
 * domain modules can transparently access env bindings (KV, Service Bindings,
 * secrets) and ctx.waitUntil() without rewriting every function signature.
 */
export function runWithRuntime(context, fn) {
  return runtimeStorage.run(context || {}, fn);
}

export function getRuntime() {
  return runtimeStorage.getStore() || {};
}

export function getEnv(key, fallback = '') {
  const ctx = getRuntime();
  if (ctx.env && Object.prototype.hasOwnProperty.call(ctx.env, key)) {
    const val = ctx.env[key];
    if (val !== undefined && val !== null && val !== '') {
      return String(val);
    }
  }
  if (typeof process !== 'undefined' && process.env) {
    const val = process.env[key];
    if (val !== undefined && val !== null && val !== '') {
      return String(val);
    }
  }
  return fallback;
}

export function getKvNamespace() {
  const ctx = getRuntime();
  const kv = ctx.env?.CLASSSYNC_KV;
  if (kv && typeof kv.get === 'function' && typeof kv.put === 'function') {
    return kv;
  }
  return null;
}

export function getNotebookLmServiceBinding() {
  const ctx = getRuntime();
  const svc = ctx.env?.NOTEBOOKLM_BRIDGE;
  if (svc && typeof svc.fetch === 'function') {
    return svc;
  }
  return null;
}

export function isCloudflareRuntime() {
  const ctx = getRuntime();
  if (ctx.isCloudflare) return true;
  if (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers') {
    return true;
  }
  return false;
}

export function waitUntil(promise) {
  const ctx = getRuntime();
  if (ctx.ctx && typeof ctx.ctx.waitUntil === 'function') {
    try {
      ctx.ctx.waitUntil(Promise.resolve(promise).catch(() => {}));
      return;
    } catch {
      // fall through
    }
  }
  Promise.resolve(promise).catch(() => {});
}
