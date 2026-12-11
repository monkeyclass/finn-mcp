/**
 * Polite HTTP client for finn.no: one request at a time, a minimum gap between
 * requests, a small in-memory cache, timeouts and backoff on 429/5xx.
 * Personal, low-volume use only (FINN's terms do not allow systematic data collection).
 */

export const BASE = 'https://www.finn.no';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class FinnError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'FinnError';
  }
}

export interface HttpOptions {
  minGapMs?: number;
  cacheTtlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  session?: SessionProvider;
}

/** Supplies the login cookies for authenticated requests and receives updates. */
export interface SessionProvider {
  cookieHeader(url: string): Promise<string | undefined>;
  onSetCookie(url: string, lines: string[]): Promise<void>;
}

export interface AuthResponse {
  status: number;
  text: string;
  url: string;
}

interface CacheEntry {
  at: number;
  body: string;
}

export class Http {
  private last = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, CacheEntry>();
  private readonly minGapMs: number;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: HttpOptions = {}) {
    this.minGapMs = opts.minGapMs ?? 1500;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5 * 60_000;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** GET a finn.no path (or absolute finn.no URL) and return the body as text. */
  async getText(pathOrUrl: string, init: { accept?: string; noCache?: boolean } = {}): Promise<string> {
    const url = toFinnUrl(pathOrUrl);
    const key = url;
    const hit = this.cache.get(key);
    if (!init.noCache && hit && Date.now() - hit.at < this.cacheTtlMs) return hit.body;

    const body = await this.serial(() => this.fetchWithRetry(url, init));
    this.cache.set(key, { at: Date.now(), body });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
    return body;
  }

  async getJson<T>(pathOrUrl: string, init: { noCache?: boolean } = {}): Promise<T> {
    const text = await this.getText(pathOrUrl, { ...init, accept: 'application/json' });
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new FinnError(`FINN returned something that is not JSON for ${pathOrUrl}`);
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.last + this.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * An authenticated request with the stored FINN session. Never cached. Redirects are
   * followed by hand so cookies set along the way are kept; a redirect to the login
   * page means the session is gone.
   */
  async authed(
    method: string,
    pathOrUrl: string,
    init: { body?: string | FormData; headers?: Record<string, string>; accept?: string } = {},
  ): Promise<AuthResponse> {
    const session = this.opts.session;
    if (!session) throw new FinnError('Not logged in to FINN. Run `finn-mcp login` in a terminal first.');
    return this.serial(async () => {
      let url = toFinnUrl(pathOrUrl);
      let m = method.toUpperCase();
      let body = init.body;
      for (let hop = 0; hop < 6; hop++) {
        const cookie = await session.cookieHeader(url);
        if (!cookie) throw new FinnError('Not logged in to FINN. Run `finn-mcp login` in a terminal first.');
        const headers: Record<string, string> = {
          'user-agent': UA,
          accept: init.accept ?? 'application/json',
          'accept-language': 'nb-NO,nb;q=0.9,no;q=0.8,en;q=0.6',
          origin: BASE,
          referer: `${BASE}/my-items`,
          ...init.headers,
          cookie,
        };
        if (typeof body === 'string' && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json';
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        let res: Response;
        try {
          res = await this.fetchImpl(url, { method: m, headers, body, signal: ctrl.signal, redirect: 'manual' });
        } catch (e) {
          throw new FinnError(`Could not reach FINN: ${(e as Error).message}`);
        } finally {
          clearTimeout(timer);
        }
        const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        if (sc.length) await session.onSetCookie(url, sc);
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) break;
          const next = new URL(loc, url);
          if (/\/auth\/login|login\.schibsted|login\.finn\.no|id\.finn\.no|login\.vend\.(no|dk)/.test(next.href)) {
            throw new FinnError('Your FINN login has expired. Run `finn-mcp login` in a terminal.', 401);
          }
          url = toFinnUrl(next.href);
          if (res.status !== 307 && res.status !== 308) {
            m = 'GET';
            body = undefined;
          }
          continue;
        }
        if (res.status === 401) throw new FinnError('FINN says you are not logged in. Run `finn-mcp login` in a terminal.', 401);
        return { status: res.status, text: await res.text(), url };
      }
      throw new FinnError('Too many redirects from FINN.');
    });
  }

  private async fetchWithRetry(url: string, init: { accept?: string }): Promise<string> {
    const headers: Record<string, string> = {
      'user-agent': UA,
      accept: init.accept ?? 'text/html,application/xhtml+xml',
      'accept-language': 'nb-NO,nb;q=0.9,no;q=0.8,en;q=0.6',
    };
    let delay = 2000;
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      let res: Response;
      try {
        res = await this.fetchImpl(url, { headers, signal: ctrl.signal, redirect: 'follow' });
      } catch (e) {
        clearTimeout(timer);
        if (attempt < 2) {
          await sleep(delay);
          delay *= 2;
          continue;
        }
        throw new FinnError(`Could not reach FINN: ${(e as Error).message}`);
      }
      clearTimeout(timer);
      if (res.ok) return await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30_000) : delay);
        delay *= 2;
        continue;
      }
      if (res.status === 404) throw new FinnError('Not found on FINN (the listing may be sold or removed).', 404);
      if (res.status === 401 || res.status === 403)
        throw new FinnError(`FINN refused the request (${res.status}). If this needs your account, run \`finn-mcp login\` again.`, res.status);
      throw new FinnError(`FINN answered ${res.status} ${res.statusText}`, res.status);
    }
  }
}

export function toFinnUrl(pathOrUrl: string): string {
  const u = new URL(pathOrUrl, BASE);
  if (u.protocol !== 'https:' || !/(^|\.)finn\.no$/.test(u.hostname)) {
    throw new FinnError(`Refusing to fetch a non-FINN address: ${u.hostname}`);
  }
  return u.href;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
