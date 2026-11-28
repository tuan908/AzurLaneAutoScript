// Interceptors for HttpClient: request IDs, retries with backoff, per-attempt timeouts.
// Order matters. Register the ID first so retries share it, and retry before timeout so
// each attempt gets its own deadline:
//
//   .requestInterceptor(new RequestIdInterceptor())
//   .requestInterceptor(new RetryInterceptor())
//   .requestInterceptor(new TimeoutInterceptor(15_000))
import type {
  ClientHttpRequestExecution,
  ClientHttpRequestInterceptor,
  HttpMethod,
  HttpRequest,
} from "./http-client";
import { observationOf } from "./http-observation";

export const REQUEST_ID_HEADER = "X-Request-Id";

/** Request attribute: `true` sends the request once, whatever the method. */
export const RETRY_DISABLED = "http.retry.disabled";
/** Request attribute: a timeout in ms for this request; 0 disables it. */
export const TIMEOUT_MS = "http.timeout.ms";

/** 16 hex digits. getRandomValues, unlike randomUUID, also works on plain-http LAN pages. */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Sends an `X-Request-Id` per call, the same on every retry, so a failure in the browser
 * console and the server log line for it can be matched. A caller's own header is kept.
 */
export class RequestIdInterceptor implements ClientHttpRequestInterceptor {
  constructor(private readonly generate: () => string = newRequestId) {}

  intercept(
    request: HttpRequest,
    body: BodyInit | undefined,
    execution: ClientHttpRequestExecution,
  ): Promise<Response> {
    const existing = Object.entries(request.headers).find(
      ([name]) => name.toLowerCase() === REQUEST_ID_HEADER.toLowerCase(),
    )?.[1];
    const id = existing ?? this.generate();
    const observation = observationOf(request);
    if (observation) observation.requestId = id;
    if (existing) return execution(request, body);
    return execution(
      { ...request, headers: { ...request.headers, [REQUEST_ID_HEADER]: id } },
      body,
    );
  }
}

export function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

/** fetch rejects with a TypeError when the network fails, before any response. */
function isTransient(error: unknown): boolean {
  return error instanceof TypeError || isTimeout(error);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Retry-After as seconds or an HTTP date, in ms; undefined when absent or unreadable. */
function retryAfterMs(response: Response, now: number): number | undefined {
  const value = response.headers.get("Retry-After");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export interface RetryOptions {
  /** Attempts in total, the first one included. */
  maxAttempts?: number;
  initialDelayMs?: number;
  multiplier?: number;
  maxDelayMs?: number;
  /** Each delay is shortened by up to this fraction at random, so clients spread out. */
  jitter?: number;
  /** Only these are retried: replaying them cannot do the work twice. */
  methods?: readonly HttpMethod[];
  /** Responses worth another try; anything else is returned as it is. */
  statuses?: readonly number[];
  random?: () => number;
}

/**
 * Retries idempotent requests after a network failure, a timeout, or a transient status
 * (408, 429, 502, 503, 504), with exponential backoff and jitter. It honours Retry-After up
 * to maxDelayMs; a longer wait returns the response instead. It never retries once the
 * caller's signal is aborted, nor a body that can only be read once.
 */
export class RetryInterceptor implements ClientHttpRequestInterceptor {
  private readonly maxAttempts: number;
  private readonly initialDelayMs: number;
  private readonly multiplier: number;
  private readonly maxDelayMs: number;
  private readonly jitter: number;
  private readonly methods: ReadonlySet<HttpMethod>;
  private readonly statuses: ReadonlySet<number>;
  private readonly random: () => number;

  constructor(options: RetryOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.initialDelayMs = options.initialDelayMs ?? 300;
    this.multiplier = options.multiplier ?? 2;
    this.maxDelayMs = options.maxDelayMs ?? 5_000;
    this.jitter = options.jitter ?? 0.2;
    this.methods = new Set(options.methods ?? ["GET", "HEAD", "PUT", "DELETE"]);
    this.statuses = new Set(options.statuses ?? [408, 429, 502, 503, 504]);
    this.random = options.random ?? Math.random;
  }

  async intercept(
    request: HttpRequest,
    body: BodyInit | undefined,
    execution: ClientHttpRequestExecution,
  ): Promise<Response> {
    if (
      request.attributes[RETRY_DISABLED] === true ||
      !this.methods.has(request.method) ||
      body instanceof ReadableStream
    )
      return execution(request, body);

    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await execution(request, body);
      } catch (error) {
        if (request.signal?.aborted || attempt >= this.maxAttempts || !isTransient(error))
          throw error;
        await this.pause(request, this.backoff(attempt));
        continue;
      }
      if (!this.statuses.has(response.status) || attempt >= this.maxAttempts) return response;
      const delay = retryAfterMs(response, Date.now()) ?? this.backoff(attempt);
      if (delay > this.maxDelayMs) return response;
      await response.body?.cancel().catch(() => undefined);
      await this.pause(request, delay);
    }
  }

  private backoff(attempt: number): number {
    const base = Math.min(this.maxDelayMs, this.initialDelayMs * this.multiplier ** (attempt - 1));
    return Math.round(base * (1 - this.jitter * this.random()));
  }

  private async pause(request: HttpRequest, ms: number) {
    const observation = observationOf(request);
    if (observation) observation.retries++;
    await sleep(ms, request.signal);
  }
}

/**
 * Fails an attempt with a TimeoutError when the response headers take longer than
 * `timeoutMs`. Reading the body is not timed, so long-lived streams are safe.
 */
export class TimeoutInterceptor implements ClientHttpRequestInterceptor {
  constructor(private readonly timeoutMs: number) {}

  async intercept(
    request: HttpRequest,
    body: BodyInit | undefined,
    execution: ClientHttpRequestExecution,
  ): Promise<Response> {
    const override = request.attributes[TIMEOUT_MS];
    const ms = typeof override === "number" ? override : this.timeoutMs;
    if (!(ms > 0) || !Number.isFinite(ms)) return execution(request, body);

    const deadline = new AbortController();
    const timer = setTimeout(
      () =>
        deadline.abort(
          new DOMException(
            `${request.method} ${request.uri} timed out after ${ms} ms`,
            "TimeoutError",
          ),
        ),
      ms,
    );
    const signal = request.signal
      ? AbortSignal.any([request.signal, deadline.signal])
      : deadline.signal;
    try {
      return await execution({ ...request, signal }, body);
    } finally {
      clearTimeout(timer);
    }
  }
}
