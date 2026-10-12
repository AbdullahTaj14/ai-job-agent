import robotsParser from "robots-parser";
import { SourceError } from "./types";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type HttpClientOptions = {
  fetch?: FetchLike;
  userAgent?: string;
  /** Minimum gap between two requests to the same host. */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type HttpRequest = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Check robots.txt first. Used for HTML pages; documented JSON APIs skip it. */
  respectRobots?: boolean;
  /** Per-host override of the minimum request gap. */
  minIntervalMs?: number;
  /** For endpoints known to return very large listings. */
  timeoutMs?: number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Blocks private, loopback and link-local targets so a posting cannot point us at internal services. */
export function assertPublicHttpUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SourceError("Not a valid URL.", "invalid_response", false);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SourceError("Only http(s) URLs are allowed.", "blocked", false);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isPrivateV4 =
    /^(10\.|127\.|0\.|169\.254\.|192\.168\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  const isPrivateV6 = host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    isPrivateV4 ||
    isPrivateV6
  ) {
    throw new SourceError("Refusing to fetch a private or local address.", "blocked", false);
  }
  return url;
}

/**
 * The one way discovery code talks to the outside world: identifies itself
 * honestly, throttles per host, honours robots.txt for pages, caps response
 * size, and never follows a URL to a private network.
 */
export class HttpClient {
  private fetchImpl: FetchLike;
  private userAgent: string;
  private minIntervalMs: number;
  private timeoutMs: number;
  private maxBytes: number;
  private sleep: (ms: number) => Promise<void>;
  private lastRequestAt = new Map<string, number>();
  private robots = new Map<string, ReturnType<typeof robotsParser> | null>();
  /** Set in tests that serve fixtures from localhost. */
  allowPrivateHosts = false;

  constructor(options: HttpClientOptions = {}) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.userAgent = options.userAgent ?? "JobAgent/0.1 (personal job-search assistant)";
    this.minIntervalMs = options.minIntervalMs ?? 1200;
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this.maxBytes = options.maxBytes ?? 15 * 1024 * 1024;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private async throttle(host: string, minIntervalMs: number): Promise<void> {
    const last = this.lastRequestAt.get(host) ?? 0;
    const wait = last + minIntervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.lastRequestAt.set(host, Date.now());
  }

  private parse(input: string): URL {
    return this.allowPrivateHosts ? new URL(input) : assertPublicHttpUrl(input);
  }

  async isAllowedByRobots(input: string): Promise<boolean> {
    const url = this.parse(input);
    const origin = url.origin;
    if (!this.robots.has(origin)) {
      try {
        await this.throttle(url.host, this.minIntervalMs);
        const res = await this.fetchImpl(`${origin}/robots.txt`, {
          headers: { "user-agent": this.userAgent },
          signal: AbortSignal.timeout(10_000),
          redirect: "follow",
        });
        if (res.status === 401 || res.status === 403) {
          // The site refuses crawlers outright; treat everything as disallowed.
          this.robots.set(origin, robotsParser(`${origin}/robots.txt`, "User-agent: *\nDisallow: /"));
        } else if (res.ok) {
          this.robots.set(origin, robotsParser(`${origin}/robots.txt`, await res.text()));
        } else {
          this.robots.set(origin, null); // no robots file: no restrictions stated
        }
      } catch {
        this.robots.set(origin, null);
      }
    }
    const rules = this.robots.get(origin);
    return rules ? rules.isAllowed(url.toString(), this.userAgent) !== false : true;
  }

  async request(input: string, req: HttpRequest = {}): Promise<{ status: number; text: string; headers: Headers; url: string }> {
    const url = this.parse(input);
    if (req.respectRobots && !(await this.isAllowedByRobots(input))) {
      throw new SourceError(`robots.txt does not allow automated access to ${url.host}${url.pathname}.`, "blocked", false);
    }

    let lastError: SourceError | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.throttle(url.host, req.minIntervalMs ?? this.minIntervalMs);
      let res: Response;
      try {
        res = await this.fetchImpl(url.toString(), {
          method: req.method ?? "GET",
          headers: { "user-agent": this.userAgent, accept: "application/json, text/html;q=0.9, */*;q=0.5", ...req.headers },
          body: req.body,
          signal: AbortSignal.timeout(req.timeoutMs ?? this.timeoutMs),
          redirect: "follow",
        });
      } catch {
        lastError = new SourceError(`Could not reach ${url.host}.`, "network", true);
        await this.sleep(800 * 2 ** attempt);
        continue;
      }

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after"));
        lastError = new SourceError(
          res.status === 429 ? `${url.host} is rate limiting requests.` : `${url.host} returned an error (${res.status}).`,
          res.status === 429 ? "rate_limited" : "network",
          true,
        );
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1500 * 2 ** attempt);
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        throw new SourceError(`${url.host} has nothing at this address (${res.status}).`, "not_found", false);
      }
      if (res.status === 401 || res.status === 403) {
        throw new SourceError(`${url.host} refused access (${res.status}).`, "blocked", false);
      }
      if (!res.ok) {
        throw new SourceError(`${url.host} returned an unexpected response (${res.status}).`, "invalid_response", false);
      }

      const length = Number(res.headers.get("content-length"));
      if (Number.isFinite(length) && length > this.maxBytes) {
        throw new SourceError(`${url.host} returned a response that is too large.`, "invalid_response", false);
      }
      const text = await res.text();
      if (text.length > this.maxBytes) {
        throw new SourceError(`${url.host} returned a response that is too large.`, "invalid_response", false);
      }
      // After redirects, the address the response actually came from.
      return { status: res.status, text, headers: res.headers, url: res.url || url.toString() };
    }
    throw lastError ?? new SourceError(`Could not reach ${url.host}.`, "network", true);
  }

  async json<T = unknown>(input: string, req: HttpRequest = {}): Promise<T> {
    const { text } = await this.request(input, req);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new SourceError(`${new URL(input).host} did not return valid JSON.`, "invalid_response", false);
    }
  }
}
