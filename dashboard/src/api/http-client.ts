// A fluent HTTP client modelled on Spring's RestClient, the one place the dashboard touches
// the network (architecture.test.ts).
//
//   const http = HttpClient.builder()
//     .baseUrl("/api/v1")
//     .requestInterceptor(new BearerTokenInterceptor(getToken))
//     .defaultStatusHandler(HttpStatus.isError, handler)
//     .build();
//
//   const status = await http
//     .get()
//     .uri("/instances/{id}", id)
//     .signal(signal)
//     .retrieve()
//     .body(InstanceStatusSchema);
//
// Spring decodes into a class; here `body` takes a zod schema and validates the response.
import * as z from "zod";

import { OBSERVATION, ObservationScope, type ObservationHandler } from "./http-observation";

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
export type HttpHeaders = Record<string, string>;
export type UriVariables = readonly unknown[] | Readonly<Record<string, unknown>>;

/** The request as interceptors and status handlers see it. Treat it as immutable. */
export interface HttpRequest {
  readonly method: HttpMethod;
  readonly uri: string;
  /** The path template before expansion, e.g. `/instances/{id}/logs`: a low-cardinality name. */
  readonly uriTemplate: string;
  readonly headers: Readonly<HttpHeaders>;
  readonly signal?: AbortSignal;
  /** Per-request settings for interceptors (`.attribute()`); never sent. */
  readonly attributes: Readonly<Record<string, unknown>>;
}

export interface ResponseEntity<T> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
}

export type ClientHttpRequestExecution = (
  request: HttpRequest,
  body: BodyInit | undefined,
) => Promise<Response>;

/** Wraps every exchange; call `execution` to continue the chain. */
export interface ClientHttpRequestInterceptor {
  intercept(
    request: HttpRequest,
    body: BodyInit | undefined,
    execution: ClientHttpRequestExecution,
  ): Promise<Response>;
}

export type StatusPredicate = (status: number) => boolean;
/** Throws to fail the call; returning normally lets the response through as a success. */
export type ErrorHandler = (request: HttpRequest, response: Response) => void | Promise<void>;

export const HttpStatus = {
  isSuccess: ((s) => s >= 200 && s < 300) as StatusPredicate,
  is4xxClientError: ((s) => s >= 400 && s < 500) as StatusPredicate,
  is5xxServerError: ((s) => s >= 500 && s < 600) as StatusPredicate,
  isError: ((s) => s >= 400) as StatusPredicate,
  value:
    (code: number): StatusPredicate =>
    (s) =>
      s === code,
} as const;

/** Any failed call: an error status, or a response that does not match its schema. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// ------------------------------------------------------------------ URIs

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:\/\//i;
const VARIABLE = /\{([^{}]+)\}/g;

function expand(template: string, variables: UriVariables): string {
  let position = 0;
  return template.replace(VARIABLE, (_, name: string) => {
    const value = Array.isArray(variables)
      ? variables[position++]
      : (variables as Record<string, unknown>)[name];
    if (value === undefined || value === null)
      throw new Error(`No value for URI variable {${name}} in ${template}`);
    return encodeURIComponent(String(value));
  });
}

/** Builds a URI from a path template and query parameters, encoding every value. */
export class UriBuilder {
  /** The path template so far, without query parameters. */
  template = "";
  private readonly query = new URLSearchParams();

  path(template: string): this {
    this.template += template;
    return this;
  }

  /** Adds one entry per value; null and undefined values are skipped. */
  queryParam(name: string, ...values: unknown[]): this {
    for (const value of values)
      if (value !== undefined && value !== null) this.query.append(name, String(value));
    return this;
  }

  build(...variables: unknown[]): string {
    const single = variables.length === 1 ? variables[0] : undefined;
    const named =
      typeof single === "object" && single !== null && !Array.isArray(single)
        ? (single as Record<string, unknown>)
        : variables;
    const query = this.query.toString();
    return expand(this.template, named) + (query ? `?${query}` : "");
  }
}

// ------------------------------------------------------------------ client

interface StatusHandler {
  readonly predicate: StatusPredicate;
  readonly handler: ErrorHandler;
}

interface ClientConfig {
  readonly baseUrl: string;
  readonly defaultHeaders: Readonly<HttpHeaders>;
  readonly interceptors: readonly ClientHttpRequestInterceptor[];
  readonly statusHandlers: readonly StatusHandler[];
  readonly observationHandlers: readonly ObservationHandler[];
  readonly fetch: typeof fetch;
}

/** Applies when no configured handler matched: any 4xx/5xx becomes an `http_error`. */
const fallbackStatusHandler: StatusHandler = {
  predicate: HttpStatus.isError,
  async handler(request, response) {
    const body: unknown = await response.json().catch((error: unknown) => {
      if (request.signal?.aborted) throw error;
      return {};
    });
    throw new ApiError(response.status, "http_error", response.statusText, asRecord(body));
  },
};

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export class HttpClient {
  private constructor(private readonly config: ClientConfig) {}

  static builder(): HttpClientBuilder {
    return new HttpClientBuilder();
  }

  static create(baseUrl = ""): HttpClient {
    return HttpClient.builder().baseUrl(baseUrl).build();
  }

  /** @internal Used by HttpClientBuilder. */
  static fromConfig(config: ClientConfig): HttpClient {
    return new HttpClient(config);
  }

  /** A builder seeded with this client's settings, for a variant client. */
  mutate(): HttpClientBuilder {
    return new HttpClientBuilder(this.config);
  }

  get(): RequestHeadersUriSpec {
    return this.method("GET");
  }
  head(): RequestHeadersUriSpec {
    return this.method("HEAD");
  }
  delete(): RequestHeadersUriSpec {
    return this.method("DELETE");
  }
  post(): RequestBodyUriSpec {
    return this.method("POST");
  }
  put(): RequestBodyUriSpec {
    return this.method("PUT");
  }
  patch(): RequestBodyUriSpec {
    return this.method("PATCH");
  }

  method(method: HttpMethod): RequestBodyUriSpec {
    return new DefaultRequestSpec(this.config, method);
  }
}

export class HttpClientBuilder {
  private base: string;
  private readonly headers: HttpHeaders;
  private readonly interceptors: ClientHttpRequestInterceptor[];
  private readonly statusHandlers: StatusHandler[];
  private readonly observationHandlers: ObservationHandler[];
  private transport: typeof fetch | undefined;

  constructor(from?: ClientConfig) {
    this.base = from?.baseUrl ?? "";
    this.headers = { ...from?.defaultHeaders };
    this.interceptors = [...(from?.interceptors ?? [])];
    this.statusHandlers = [...(from?.statusHandlers ?? [])];
    this.observationHandlers = [...(from?.observationHandlers ?? [])];
    this.transport = from?.fetch;
  }

  baseUrl(url: string): this {
    this.base = url.replace(/\/+$/, "");
    return this;
  }

  defaultHeader(name: string, ...values: string[]): this {
    this.headers[name] = values.join(", ");
    return this;
  }

  /** Runs in registration order: the first one registered is the outermost. */
  requestInterceptor(interceptor: ClientHttpRequestInterceptor): this {
    this.interceptors.push(interceptor);
    return this;
  }

  defaultStatusHandler(predicate: StatusPredicate, handler: ErrorHandler): this {
    this.statusHandlers.push({ predicate, handler });
    return this;
  }

  /** Receives an observation of every call: timing, status, outcome, retries. */
  observationHandler(handler: ObservationHandler): this {
    this.observationHandlers.push(handler);
    return this;
  }

  /** The transport; defaults to the global fetch, looked up on every call. */
  fetch(transport: typeof fetch): this {
    this.transport = transport;
    return this;
  }

  build(): HttpClient {
    return HttpClient.fromConfig({
      baseUrl: this.base,
      defaultHeaders: { ...this.headers },
      interceptors: [...this.interceptors],
      statusHandlers: [...this.statusHandlers],
      observationHandlers: [...this.observationHandlers],
      fetch: this.transport ?? ((input, init) => fetch(input, init)),
    });
  }
}

// ------------------------------------------------------------------ request specs

export interface RequestHeadersSpec {
  header(name: string, ...values: string[]): this;
  headers(consumer: (headers: HttpHeaders) => void): this;
  accept(...mediaTypes: string[]): this;
  /** A setting for interceptors, e.g. `.attribute(RETRY_DISABLED, true)`. */
  attribute(name: string, value: unknown): this;
  /** Cancels the exchange, including reading the body. */
  signal(signal: AbortSignal | undefined): this;
  /** Sends the request, applies status handlers and decodes the body. */
  retrieve(): ResponseSpec;
  /** Sends the request and hands over the raw response; no status handlers run. */
  exchange<T>(handler: (request: HttpRequest, response: Response) => T | Promise<T>): Promise<T>;
}

export interface RequestHeadersUriSpec {
  uri(template: string, ...variables: unknown[]): RequestHeadersSpec;
  uri(build: (builder: UriBuilder) => string): RequestHeadersSpec;
}

export interface RequestBodySpec extends RequestHeadersSpec {
  contentType(mediaType: string): this;
  /** Objects are sent as JSON; strings, FormData, Blob and URLSearchParams as they are. */
  body(body: unknown): this;
}

export interface RequestBodyUriSpec {
  uri(template: string, ...variables: unknown[]): RequestBodySpec;
  uri(build: (builder: UriBuilder) => string): RequestBodySpec;
}

const PASSTHROUGH = [Blob, FormData, URLSearchParams, ArrayBuffer, ReadableStream].filter(
  (type) => typeof type === "function",
);

class DefaultRequestSpec implements RequestBodyUriSpec, RequestBodySpec {
  private target = "";
  private template = "";
  private readonly attributeMap: Record<string, unknown> = {};
  private readonly requestHeaders: HttpHeaders;
  private abortSignal: AbortSignal | undefined;
  private payload: { value: unknown } | undefined;

  constructor(
    private readonly config: ClientConfig,
    private readonly method: HttpMethod,
  ) {
    this.requestHeaders = { ...config.defaultHeaders };
  }

  uri(template: string | ((builder: UriBuilder) => string), ...variables: unknown[]): this {
    const builder = new UriBuilder();
    const relative =
      typeof template === "function"
        ? template(builder)
        : builder.path(template).build(...variables);
    this.template = builder.template;
    this.target = ABSOLUTE.test(relative) ? relative : this.config.baseUrl + relative;
    return this;
  }

  header(name: string, ...values: string[]): this {
    this.requestHeaders[name] = values.join(", ");
    return this;
  }

  headers(consumer: (headers: HttpHeaders) => void): this {
    consumer(this.requestHeaders);
    return this;
  }

  accept(...mediaTypes: string[]): this {
    return this.header("Accept", ...mediaTypes);
  }

  contentType(mediaType: string): this {
    return this.header("Content-Type", mediaType);
  }

  attribute(name: string, value: unknown): this {
    this.attributeMap[name] = value;
    return this;
  }

  signal(signal: AbortSignal | undefined): this {
    this.abortSignal = signal;
    return this;
  }

  body(body: unknown): this {
    this.payload = { value: body };
    return this;
  }

  retrieve(): ResponseSpec {
    return new DefaultResponseSpec(this.config, (work) => this.observe(work));
  }

  exchange<T>(handler: (request: HttpRequest, response: Response) => T | Promise<T>): Promise<T> {
    return this.observe(({ request, response }) => handler(request, response));
  }

  /** Runs one call inside an observation that ends when `work` settles. */
  private async observe<T>(work: (exchange: Exchange) => T | Promise<T>): Promise<T> {
    const scope = new ObservationScope(
      this.config.observationHandlers,
      this.method,
      this.target,
      this.template,
    );
    try {
      const exchange = await this.execute(scope);
      scope.response(exchange.response);
      const result = await work(exchange);
      scope.stop();
      return result;
    } catch (error) {
      scope.stop(error, this.abortSignal);
      throw error;
    }
  }

  private async execute(scope: ObservationScope): Promise<Exchange> {
    const headers = { ...this.requestHeaders };
    let body: BodyInit | undefined;
    if (this.payload !== undefined) {
      const { value } = this.payload;
      if (typeof value === "string" || PASSTHROUGH.some((type) => value instanceof type)) {
        body = value as BodyInit;
      } else {
        body = JSON.stringify(value);
        if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-type"))
          headers["Content-Type"] = "application/json";
      }
    }
    const request: HttpRequest = {
      method: this.method,
      uri: this.target,
      uriTemplate: this.template,
      headers,
      attributes: { ...this.attributeMap, [OBSERVATION]: scope.observation },
      ...(this.abortSignal ? { signal: this.abortSignal } : {}),
    };

    // Status handlers and errors see the request as the interceptors finally sent it.
    let sent = request;
    const transport: ClientHttpRequestExecution = (req, reqBody) => {
      sent = req;
      return this.config.fetch(req.uri, {
        method: req.method,
        headers: { ...req.headers },
        ...(req.signal ? { signal: req.signal } : {}),
        ...(reqBody === undefined ? {} : { body: reqBody }),
      });
    };
    const chain = this.config.interceptors.reduceRight<ClientHttpRequestExecution>(
      (next, interceptor) => (req, reqBody) => interceptor.intercept(req, reqBody, next),
      transport,
    );
    const response = await chain(request, body);
    return { request: sent, response };
  }
}

// ------------------------------------------------------------------ response spec

interface Exchange {
  readonly request: HttpRequest;
  readonly response: Response;
}
type Observe = <T>(work: (exchange: Exchange) => T | Promise<T>) => Promise<T>;

export interface ResponseSpec {
  /** Checked before the client's default handlers; the first match wins. */
  onStatus(predicate: StatusPredicate, handler: ErrorHandler): this;
  body<S extends z.ZodType>(schema: S): Promise<z.output<S>>;
  toEntity<S extends z.ZodType>(schema: S): Promise<ResponseEntity<z.output<S>>>;
  toBodilessEntity(): Promise<ResponseEntity<void>>;
}

class DefaultResponseSpec implements ResponseSpec {
  private readonly handlers: StatusHandler[] = [];

  constructor(
    private readonly config: ClientConfig,
    private readonly observe: Observe,
  ) {}

  onStatus(predicate: StatusPredicate, handler: ErrorHandler): this {
    this.handlers.push({ predicate, handler });
    return this;
  }

  async body<S extends z.ZodType>(schema: S): Promise<z.output<S>> {
    return (await this.toEntity(schema)).body;
  }

  toEntity<S extends z.ZodType>(schema: S): Promise<ResponseEntity<z.output<S>>> {
    return this.observe(async (exchange) => {
      const { request, response } = await this.checked(exchange);
      const text = await response.text();
      const json: unknown = text === "" ? undefined : JSON.parse(text);
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new ApiError(
          response.status,
          "invalid_response",
          `Unexpected response from ${request.method} ${request.uri}:\n${z.prettifyError(parsed.error)}`,
          { issues: parsed.error.issues },
        );
      }
      return { status: response.status, headers: response.headers, body: parsed.data };
    });
  }

  toBodilessEntity(): Promise<ResponseEntity<void>> {
    return this.observe(async (exchange) => {
      const { response } = await this.checked(exchange);
      await response.body?.cancel();
      return { status: response.status, headers: response.headers, body: undefined };
    });
  }

  private async checked(exchange: Exchange) {
    const { request, response } = exchange;
    const handlers = [...this.handlers, ...this.config.statusHandlers, fallbackStatusHandler];
    const match = handlers.find(({ predicate }) => predicate(response.status));
    if (match) await match.handler(request, response);
    return exchange;
  }
}

// ------------------------------------------------------------------ interceptors

/** Adds `Authorization: Bearer <token>` when the supplier returns a token, read per request. */
export class BearerTokenInterceptor implements ClientHttpRequestInterceptor {
  constructor(private readonly token: () => string) {}

  intercept(
    request: HttpRequest,
    body: BodyInit | undefined,
    execution: ClientHttpRequestExecution,
  ): Promise<Response> {
    const token = this.token();
    if (!token) return execution(request, body);
    return execution(
      { ...request, headers: { ...request.headers, Authorization: `Bearer ${token}` } },
      body,
    );
  }
}
