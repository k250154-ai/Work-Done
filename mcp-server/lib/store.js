import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { signBotToken, verifyBotToken } from './http.js';

const MAX_EVENTS = 1000;
const DEFAULT_STATE = () => ({
  version: 1,
  bots: [],
  events: [],
  oauth: {
    clientId: '',
    clientSecret: '',
    refreshToken: '',
    email: '',
    connectedAt: null,
    scopes: [],
  },
  totals: {
    requests: 0,
    errors: 0,
    estTokens: 0,
  },
});

function sha256Hex(value) {
  return createHash('sha256').update(String(value || '')).digest('hex');
}

function safeEqualHex(hexA, hexB) {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  return timingSafeEqual(Buffer.from(hexA, 'hex'), Buffer.from(hexB, 'hex'));
}

export function estimateTokens(bytes) {
  if (!bytes || bytes <= 0) return 0;
  return Math.max(1, Math.ceil(bytes / 4));
}

export function detectClientHint(headers = {}, explicitClient = '') {
  if (explicitClient && String(explicitClient).trim()) {
    return String(explicitClient).trim();
  }
  const hClient = headers['x-client-name'] || headers['X-Client-Name'];
  if (typeof hClient === 'string' && hClient.trim()) return hClient.trim().slice(0, 64);

  const ua = String(headers['user-agent'] || headers['User-Agent'] || '');
  const lower = ua.toLowerCase();
  if (!ua) return 'Unknown Client';
  if (lower.includes('claude')) return 'Claude';
  if (lower.includes('chatgpt') || lower.includes('openai')) return 'ChatGPT';
  if (lower.includes('cursor')) return 'Cursor';
  if (lower.includes('windsurf')) return 'Windsurf';
  if (lower.includes('gemini')) return 'Gemini CLI';
  if (lower.includes('anthropic')) return 'Anthropic MCP';
  if (lower.includes('node') || lower.includes('undici')) return 'Node Client';
  return ua.slice(0, 48);
}

const PLATFORMS = new Set(['claude', 'chatgpt', 'cursor', 'gemini', 'windsurf', 'custom']);

class TelemetryAndAuthStore {
  constructor() {
    this.state = DEFAULT_STATE();
    this.loaded = false;
    this.persistTimer = null;
    this.rateWindows = new Map(); // botId -> number[] timestamps in ms
    this.resolvedFilePath = null;
  }

  _getStoragePath() {
    if (this.resolvedFilePath) return this.resolvedFilePath;
    const customDir = process.env.CLASSSYNC_DATA_DIR;
    const candidates = customDir
      ? [path.join(customDir, 'state.json')]
      : [
          path.join(process.cwd(), '.data', 'state.json'),
          path.join('/tmp', 'classsync-mcp-state.json'),
        ];

    for (const candidate of candidates) {
      try {
        const dir = path.dirname(candidate);
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        this.resolvedFilePath = candidate;
        return candidate;
      } catch {
        // try next candidate
      }
    }
    this.resolvedFilePath = path.join('/tmp', 'classsync-mcp-state.json');
    return this.resolvedFilePath;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;

    try {
      const file = this._getStoragePath();
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8');
        if (raw.trim()) {
          this._hydrate(JSON.parse(raw));
        }
      }
    } catch {
      // start fresh in-memory
    }
  }

  _hydrate(parsed) {
    if (!parsed || typeof parsed !== 'object') return;
    const base = DEFAULT_STATE();
    this.state = {
      version: 1,
      bots: Array.isArray(parsed.bots) ? parsed.bots : base.bots,
      events: Array.isArray(parsed.events) ? parsed.events.slice(-MAX_EVENTS) : base.events,
      oauth: { ...base.oauth, ...(parsed.oauth || {}) },
      totals: { ...base.totals, ...(parsed.totals || {}) },
    };
  }

  _schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushPersist();
    }, 150);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  async flushPersist() {
    const payload = JSON.stringify(this.state);
    try {
      const file = this._getStoragePath();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // ignore disk failure on read-only environments
    }
  }

  resetForTests() {
    this.state = DEFAULT_STATE();
    this.rateWindows.clear();
    this.loaded = true;
    this.resolvedFilePath = null;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }

  // ---- Bot Management ----
  _generateToken(bot) {
    return signBotToken(bot.platform, {
      i: bot.id,
      n: bot.name,
      p: bot.platform,
      r: bot.rateLimitPerMin || 0,
      s: bot.scopes || ['read_classroom', 'read_files'],
      v: bot.keyVersion || 1,
    });
  }

  _sanitizeBot(bot) {
    const avgLatencyMs = bot.requestCount > 0 ? Math.round(bot.totalLatencyMs / bot.requestCount) : 0;
    return {
      id: bot.id,
      name: bot.name,
      platform: bot.platform,
      keyPreview: bot.keyPreview,
      enabled: bot.enabled,
      rateLimitPerMin: bot.rateLimitPerMin,
      scopes: bot.scopes,
      createdAt: bot.createdAt,
      lastUsedAt: bot.lastUsedAt,
      requestCount: bot.requestCount,
      errorCount: bot.errorCount,
      avgLatencyMs,
      totalEstTokens: bot.totalEstTokens,
    };
  }

  async listBots() {
    await this.ensureLoaded();
    return this.state.bots.map((b) => this._sanitizeBot(b));
  }

  async createBot({ name, platform = 'custom', rateLimitPerMin = 60, scopes = ['read_classroom', 'read_files'] }) {
    await this.ensureLoaded();
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Bot name is required');
    const cleanPlatform = PLATFORMS.has(String(platform).toLowerCase())
      ? String(platform).toLowerCase()
      : 'custom';
    const cleanRate = Math.max(0, Number.parseInt(rateLimitPerMin, 10) || 0);
    const cleanScopes = Array.isArray(scopes) && scopes.length ? scopes : ['read_classroom', 'read_files'];
    const id = `bot_${randomBytes(6).toString('hex')}`;
    const bot = {
      id,
      name: cleanName.slice(0, 60),
      platform: cleanPlatform,
      keyVersion: 1,
      keyHash: '',
      keyPreview: '',
      enabled: true,
      rateLimitPerMin: cleanRate,
      scopes: cleanScopes,
      createdAt: Date.now(),
      lastUsedAt: null,
      requestCount: 0,
      errorCount: 0,
      totalLatencyMs: 0,
      totalEstTokens: 0,
    };
    const token = this._generateToken(bot);
    bot.keyHash = sha256Hex(token);
    bot.keyPreview = `${token.slice(0, 10)}...${token.slice(-4)}`;
    this.state.bots.unshift(bot);
    this._schedulePersist();
    return { bot: this._sanitizeBot(bot), token };
  }

  async updateBot(id, patch = {}) {
    await this.ensureLoaded();
    const bot = this.state.bots.find((b) => b.id === id);
    if (!bot) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) {
      bot.name = patch.name.trim().slice(0, 60);
    }
    if (typeof patch.enabled === 'boolean') {
      bot.enabled = patch.enabled;
    }
    if (patch.rateLimitPerMin !== undefined) {
      const parsed = Number.parseInt(patch.rateLimitPerMin, 10);
      if (Number.isFinite(parsed) && parsed >= 0) bot.rateLimitPerMin = parsed;
    }
    if (Array.isArray(patch.scopes) && patch.scopes.length > 0) {
      bot.scopes = patch.scopes;
    }
    this._schedulePersist();
    return this._sanitizeBot(bot);
  }

  async rotateBotKey(id) {
    await this.ensureLoaded();
    const bot = this.state.bots.find((b) => b.id === id);
    if (!bot) return null;
    bot.keyVersion = (bot.keyVersion || 1) + 1;
    const token = this._generateToken(bot);
    bot.keyHash = sha256Hex(token);
    bot.keyPreview = `${token.slice(0, 10)}...${token.slice(-4)}`;
    this._schedulePersist();
    return { bot: this._sanitizeBot(bot), token };
  }

  async deleteBot(id) {
    await this.ensureLoaded();
    const idx = this.state.bots.findIndex((b) => b.id === id);
    if (idx === -1) return false;
    this.state.bots.splice(idx, 1);
    this.rateWindows.delete(id);
    this._schedulePersist();
    return true;
  }

  // ---- Auth & Rate Limit ----
  async verifyToken(secret) {
    await this.ensureLoaded();
    const raw = String(secret || '').trim();
    if (!raw) {
      return { authorized: false, status: 401, error: 'missing_credentials' };
    }

    const providedDigest = sha256Hex(raw);
    for (const bot of this.state.bots) {
      if (safeEqualHex(providedDigest, bot.keyHash)) {
        if (!bot.enabled) {
          return {
            authorized: false,
            status: 403,
            error: 'bot_disabled',
            bot: this._sanitizeBot(bot),
          };
        }
        if (bot.rateLimitPerMin > 0) {
          const now = Date.now();
          const cutoff = now - 60_000;
          const prev = (this.rateWindows.get(bot.id) || []).filter((ts) => ts > cutoff);
          if (prev.length >= bot.rateLimitPerMin) {
            const retryAfterSec = Math.max(1, Math.ceil((prev[0] + 60_000 - now) / 1000));
            this.rateWindows.set(bot.id, prev);
            return {
              authorized: false,
              status: 429,
              error: 'rate_limited',
              retryAfterSec,
              bot: this._sanitizeBot(bot),
            };
          }
          prev.push(now);
          this.rateWindows.set(bot.id, prev);
        }
        return { authorized: true, bot: this._sanitizeBot(bot), isMaster: false };
      }
    }

    const signedBot = verifyBotToken(raw);
    if (signedBot) {
      const localBot = this.state.bots.find((b) => b.id === signedBot.i);
      if (localBot) {
        if ((localBot.keyVersion || 1) !== (signedBot.v || 1)) {
          return { authorized: false, status: 401, error: 'invalid_credentials' };
        }
        if (!localBot.enabled) {
          return {
            authorized: false,
            status: 403,
            error: 'bot_disabled',
            bot: this._sanitizeBot(localBot),
          };
        }
      }
      const effectiveBot = localBot
        ? this._sanitizeBot(localBot)
        : {
            id: signedBot.i,
            name: String(signedBot.n || 'Bot Connector'),
            platform: String(signedBot.p || 'custom'),
            enabled: true,
            rateLimitPerMin: Math.max(0, Number.parseInt(signedBot.r, 10) || 0),
            scopes: Array.isArray(signedBot.s) && signedBot.s.length ? signedBot.s : ['read_classroom', 'read_files'],
          };
      if (effectiveBot.rateLimitPerMin > 0) {
        const now = Date.now();
        const cutoff = now - 60_000;
        const prev = (this.rateWindows.get(effectiveBot.id) || []).filter((ts) => ts > cutoff);
        if (prev.length >= effectiveBot.rateLimitPerMin) {
          const retryAfterSec = Math.max(1, Math.ceil((prev[0] + 60_000 - now) / 1000));
          this.rateWindows.set(effectiveBot.id, prev);
          return {
            authorized: false,
            status: 429,
            error: 'rate_limited',
            retryAfterSec,
            bot: effectiveBot,
          };
        }
        prev.push(now);
        this.rateWindows.set(effectiveBot.id, prev);
      }
      return { authorized: true, bot: effectiveBot, isMaster: false };
    }

    const master = String(process.env.MCP_SECRET || '');
    if (master.length > 0) {
      const providedBuf = Buffer.from(raw);
      const expectedBuf = Buffer.from(master);
      if (providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf)) {
        return {
          authorized: true,
          isMaster: true,
          bot: {
            id: 'master',
            name: 'Master Secret',
            platform: 'shared',
            enabled: true,
            rateLimitPerMin: 0,
            scopes: ['read_classroom', 'read_files'],
          },
        };
      }
    }

    return { authorized: false, status: 401, error: 'invalid_credentials' };
  }

  // ---- Usage Telemetry ----
  async recordUsage({
    botId = 'master',
    botName = 'Master Secret',
    platform = 'shared',
    transport = 'mcp-http',
    operation = 'unknown',
    targetSummary = '',
    statusCode = 200,
    latencyMs = 0,
    cacheStatus = 'BYPASS',
    bytesOut = 0,
    clientHint = '',
    errorMessage = '',
  }) {
    await this.ensureLoaded();
    const estTokens = estimateTokens(bytesOut);
    const cleanLatency = Math.max(0, Math.round(Number(latencyMs) || 0));
    const event = {
      id: `evt_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
      timestamp: Date.now(),
      botId,
      botName,
      platform,
      transport,
      operation,
      targetSummary: String(targetSummary || '').slice(0, 140),
      statusCode,
      latencyMs: cleanLatency,
      cacheStatus,
      bytesOut,
      estTokens,
      clientHint: String(clientHint || '').slice(0, 64),
      ...(errorMessage ? { errorMessage: String(errorMessage).slice(0, 240) } : {}),
    };

    this.state.events.push(event);
    if (this.state.events.length > MAX_EVENTS) {
      this.state.events.splice(0, this.state.events.length - MAX_EVENTS);
    }

    this.state.totals.requests += 1;
    if (statusCode >= 400) this.state.totals.errors += 1;
    this.state.totals.estTokens += estTokens;

    const bot = this.state.bots.find((b) => b.id === botId);
    if (bot) {
      bot.lastUsedAt = event.timestamp;
      bot.requestCount += 1;
      if (statusCode >= 400) bot.errorCount += 1;
      bot.totalLatencyMs += cleanLatency;
      bot.totalEstTokens += estTokens;
    }

    this._schedulePersist();
    return event;
  }

  async clearEvents() {
    await this.ensureLoaded();
    this.state.events = [];
    this._schedulePersist();
  }

  async getStats({
    window = '24h',
    botId = '',
    operation = '',
    cacheStatus = '',
    errorsOnly = false,
    limit = 100,
  } = {}) {
    await this.ensureLoaded();
    const now = Date.now();
    const windowMs =
      window === '1h'
        ? 3_600_000
        : window === '24h'
          ? 86_400_000
          : window === '7d'
            ? 7 * 86_400_000
            : null;

    const minTs = windowMs ? now - windowMs : 0;
    const inWindow = this.state.events.filter((e) => e.timestamp >= minTs);

    const filtered = inWindow.filter((e) => {
      if (botId && e.botId !== botId) return false;
      if (operation && e.operation !== operation) return false;
      if (cacheStatus && e.cacheStatus !== cacheStatus) return false;
      if (errorsOnly && e.statusCode < 400) return false;
      return true;
    });

    const latencies = inWindow.map((e) => e.latencyMs).sort((a, b) => a - b);
    const totalLatency = latencies.reduce((acc, v) => acc + v, 0);
    const avgLatencyMs = latencies.length ? Math.round(totalLatency / latencies.length) : 0;
    const p95Index = latencies.length ? Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95)) : 0;
    const p95LatencyMs = latencies.length ? latencies[p95Index] : 0;

    let cacheHits = 0;
    let cacheEvaluated = 0;
    let errorCount = 0;
    let totalEstTokens = 0;

    const botAgg = new Map();
    const opAgg = new Map();

    for (const e of inWindow) {
      if (e.statusCode >= 400) errorCount += 1;
      totalEstTokens += e.estTokens || 0;
      if (e.cacheStatus === 'HIT' || e.cacheStatus === 'STALE' || e.cacheStatus === 'PARTIAL') {
        cacheHits += 1;
        cacheEvaluated += 1;
      } else if (e.cacheStatus === 'MISS') {
        cacheEvaluated += 1;
      }

      const bKey = `${e.botId}::${e.botName}`;
      const bEntry = botAgg.get(bKey) || {
        botId: e.botId,
        botName: e.botName,
        platform: e.platform,
        requests: 0,
        errors: 0,
        totalLatency: 0,
        estTokens: 0,
        cacheHits: 0,
      };
      bEntry.requests += 1;
      if (e.statusCode >= 400) bEntry.errors += 1;
      bEntry.totalLatency += e.latencyMs;
      bEntry.estTokens += e.estTokens || 0;
      if (e.cacheStatus === 'HIT' || e.cacheStatus === 'STALE') bEntry.cacheHits += 1;
      botAgg.set(bKey, bEntry);

      const oEntry = opAgg.get(e.operation) || {
        operation: e.operation,
        requests: 0,
        errors: 0,
        totalLatency: 0,
        estTokens: 0,
        cacheHits: 0,
      };
      oEntry.requests += 1;
      if (e.statusCode >= 400) oEntry.errors += 1;
      oEntry.totalLatency += e.latencyMs;
      oEntry.estTokens += e.estTokens || 0;
      if (e.cacheStatus === 'HIT' || e.cacheStatus === 'STALE') oEntry.cacheHits += 1;
      opAgg.set(e.operation, oEntry);
    }

    // Build 12-bucket sparkline over selected window (default 24h -> 2h buckets)
    const spanMs = windowMs || Math.max(3_600_000, now - (inWindow[0]?.timestamp || now - 3_600_000));
    const bucketCount = 12;
    const bucketSize = spanMs / bucketCount;
    const startTs = now - spanMs;
    const timeline = Array.from({ length: bucketCount }, (_, idx) => ({
      startTs: Math.round(startTs + idx * bucketSize),
      requests: 0,
      cacheHits: 0,
      errors: 0,
    }));
    for (const e of inWindow) {
      const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((e.timestamp - startTs) / bucketSize)));
      timeline[idx].requests += 1;
      if (e.cacheStatus === 'HIT' || e.cacheStatus === 'STALE') timeline[idx].cacheHits += 1;
      if (e.statusCode >= 400) timeline[idx].errors += 1;
    }

    const byBot = Array.from(botAgg.values())
      .map((b) => ({
        ...b,
        avgLatencyMs: b.requests ? Math.round(b.totalLatency / b.requests) : 0,
      }))
      .sort((a, b) => b.requests - a.requests);

    const byOperation = Array.from(opAgg.values())
      .map((o) => ({
        ...o,
        avgLatencyMs: o.requests ? Math.round(o.totalLatency / o.requests) : 0,
      }))
      .sort((a, b) => b.requests - a.requests);

    const activeBots = this.state.bots.filter((b) => b.enabled).length;
    const cacheHitRatePct = cacheEvaluated > 0 ? Math.round((cacheHits / cacheEvaluated) * 1000) / 10 : 0;

    return {
      window,
      summary: {
        totalRequests: inWindow.length,
        lifetimeRequests: this.state.totals.requests,
        errorCount,
        cacheHits,
        cacheHitRatePct,
        avgLatencyMs,
        p95LatencyMs,
        totalEstTokens,
        activeBots,
        totalBots: this.state.bots.length,
      },
      byBot,
      byOperation,
      timeline,
      events: filtered.slice(-Math.max(1, Math.min(250, limit))).reverse(),
    };
  }

  // ---- Google OAuth ----
  async saveOAuthConfig({ clientId, clientSecret, refreshToken, email, scopes } = {}) {
    await this.ensureLoaded();
    const prev = this.state.oauth || {};
    this.state.oauth = {
      clientId: clientId !== undefined ? String(clientId).trim() : (prev.clientId || ''),
      clientSecret: clientSecret !== undefined ? String(clientSecret).trim() : (prev.clientSecret || ''),
      refreshToken: refreshToken !== undefined ? String(refreshToken).trim() : (prev.refreshToken || ''),
      email: email !== undefined ? String(email).trim() : (prev.email || ''),
      connectedAt: refreshToken ? Date.now() : (prev.connectedAt || null),
      scopes: Array.isArray(scopes) ? scopes : (prev.scopes || []),
    };
    this._schedulePersist();
  }

  async saveOAuthToken({ refreshToken, email = '', scopes = [] }) {
    await this.ensureLoaded();
    const prev = this.state.oauth || {};
    this.state.oauth = {
      ...prev,
      refreshToken: String(refreshToken || ''),
      email: String(email || prev.email || ''),
      connectedAt: Date.now(),
      scopes: Array.isArray(scopes) ? scopes : [],
    };
    this._schedulePersist();
  }

  async clearOAuthToken() {
    await this.ensureLoaded();
    this.state.oauth = {
      ...(this.state.oauth || {}),
      refreshToken: '',
      email: '',
      connectedAt: null,
      scopes: [],
    };
    this._schedulePersist();
  }

  async getEffectiveGoogleConfig() {
    await this.ensureLoaded();
    const o = this.state.oauth || {};
    return {
      clientId: o.clientId || process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: o.clientSecret || process.env.GOOGLE_CLIENT_SECRET || '',
      refreshToken: o.refreshToken || process.env.GOOGLE_REFRESH_TOKEN || '',
    };
  }

  async getEffectiveRefreshToken() {
    const cfg = await this.getEffectiveGoogleConfig();
    return cfg.refreshToken;
  }

  async hydrateOAuthFromCookie(cookieOAuth) {
    if (!cookieOAuth || typeof cookieOAuth !== 'object') return false;
    await this.ensureLoaded();
    const prev = this.state.oauth || {};
    let changed = false;
    const next = { ...prev };
    if (!next.clientId && cookieOAuth.clientId) {
      next.clientId = String(cookieOAuth.clientId);
      changed = true;
    }
    if (!next.clientSecret && cookieOAuth.clientSecret) {
      next.clientSecret = String(cookieOAuth.clientSecret);
      changed = true;
    }
    if (!next.refreshToken && cookieOAuth.refreshToken) {
      next.refreshToken = String(cookieOAuth.refreshToken);
      next.connectedAt = cookieOAuth.connectedAt || next.connectedAt || Date.now();
      changed = true;
    }
    if (!next.email && cookieOAuth.email) {
      next.email = String(cookieOAuth.email);
      changed = true;
    }
    if ((!next.scopes || next.scopes.length === 0) && Array.isArray(cookieOAuth.scopes) && cookieOAuth.scopes.length) {
      next.scopes = cookieOAuth.scopes;
      changed = true;
    }
    if (changed) {
      this.state.oauth = next;
    }
    return changed;
  }

  async getOAuthCookiePayload() {
    await this.ensureLoaded();
    const cfg = await this.getEffectiveGoogleConfig();
    const o = this.state.oauth || {};
    return {
      clientId: o.clientId || cfg.clientId || '',
      clientSecret: o.clientSecret || cfg.clientSecret || '',
      refreshToken: o.refreshToken || '',
      email: o.email || '',
      connectedAt: o.connectedAt || null,
    };
  }

  async getOAuthStatus() {
    await this.ensureLoaded();
    const o = this.state.oauth || {};
    const effectiveId = o.clientId || process.env.GOOGLE_CLIENT_ID || '';
    const effectiveSecret = o.clientSecret || process.env.GOOGLE_CLIENT_SECRET || '';
    const hasClientId = Boolean(effectiveId);
    const hasClientSecret = Boolean(effectiveSecret);
    const webConnected = Boolean(o.refreshToken);
    const envConnected = Boolean(process.env.GOOGLE_REFRESH_TOKEN);
    const hasRefresh = webConnected || envConnected;

    return {
      connected: Boolean(hasRefresh && hasClientId && hasClientSecret),
      mode: webConnected ? 'web-oauth' : envConnected ? 'env' : 'none',
      hasClientCredentials: hasClientId && hasClientSecret,
      clientIdPreview: effectiveId ? `${effectiveId.slice(0, 14)}...` : '',
      defaultClientId: '917421365986-tq7rrdqgdqcifqkj95gsbrom55gsqrbu.apps.googleusercontent.com',
      email: o.email || '',
      connectedAt: o.connectedAt || null,
      scopes: o.scopes || [],
      envSynced: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN),
    };
  }
}

export const store = new TelemetryAndAuthStore();
