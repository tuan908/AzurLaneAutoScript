// The API's composition root: one configured HttpClient and the services built on it.
// Features import the service instances from here; the HTTP machinery is api/http-client.ts.
import { ApiError, asRecord, BearerTokenInterceptor, HttpClient, HttpStatus } from "./http-client";
import { RequestIdInterceptor, RetryInterceptor, TimeoutInterceptor } from "./http-interceptors";
import {
  ConsoleObservationHandler,
  HttpMetrics,
  PerformanceObservationHandler,
} from "./http-observation";
import { ApiErrorBodySchema } from "./schemas";
import { ConfigService } from "./services/config-service";
import { EventService } from "./services/event-service";
import { HealthService } from "./services/health-service";
import { InstanceService } from "./services/instance-service";
import { RecoveryService } from "./services/recovery-service";

export { ApiError } from "./http-client";
export type { RouteMetrics } from "./http-observation";
export type { InstanceAction } from "./services/instance-service";
export type {
  ConfigField,
  ConfigSchema,
  ConfigTask,
  ConfigValue,
  InstancePolicy,
  InstanceStatus,
  LogLine,
  PolicyUpdate,
  Task,
} from "./schemas";

export const API = "/api/v1";
const TOKEN_KEY = "alas.token";

export function getToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string) {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage unavailable: token lasts for this page only */
  }
  memoryToken = token;
}

let memoryToken = "";

/** alasd answers errors with `{ error: { code, message } }`; anything else is an http_error. */
async function apiErrorHandler(
  request: { signal?: AbortSignal },
  response: Response,
): Promise<never> {
  const body: unknown = await response.json().catch((error: unknown) => {
    if (request.signal?.aborted) throw error;
    return {};
  });
  const parsed = ApiErrorBodySchema.safeParse(body);
  throw parsed.success
    ? new ApiError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
        asRecord(body),
      )
    : new ApiError(response.status, "http_error", response.statusText, asRecord(body));
}

/** Per-route call metrics of this dashboard session, shown on the health page. */
export const httpMetrics = new HttpMetrics();

// Interceptors run outermost first: one request ID and one token read per call, shared by
// its retries; every attempt gets its own 15 s deadline for the response headers. Only
// idempotent requests are retried.
const builder = HttpClient.builder()
  .baseUrl(API)
  .requestInterceptor(new RequestIdInterceptor())
  .requestInterceptor(new BearerTokenInterceptor(() => getToken() || memoryToken))
  .requestInterceptor(new RetryInterceptor({ maxAttempts: 3, initialDelayMs: 300 }))
  .requestInterceptor(new TimeoutInterceptor(15_000))
  .defaultStatusHandler(HttpStatus.isError, apiErrorHandler)
  .observationHandler(httpMetrics)
  .observationHandler(new ConsoleObservationHandler(import.meta.env.DEV));
if (import.meta.env.DEV) builder.observationHandler(new PerformanceObservationHandler());

export const httpClient = builder.build();

export const healthService = new HealthService(httpClient);
export const instanceService = new InstanceService(httpClient);
export const configService = new ConfigService(httpClient);
export const recoveryService = new RecoveryService(httpClient);
export const eventService = new EventService(httpClient);
