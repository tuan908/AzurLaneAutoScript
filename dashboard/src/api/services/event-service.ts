import type { HttpClient } from "../http-client";
import { RETRY_DISABLED } from "../http-interceptors";

export class EventService {
  constructor(private readonly http: HttpClient) {}

  /**
   * The raw server-sent event stream; the caller checks the status and reads the body.
   * Not retried here: the event stream reconnects with its own backoff.
   */
  open(signal: AbortSignal): Promise<Response> {
    return this.http
      .get()
      .uri("/events")
      .signal(signal)
      .attribute(RETRY_DISABLED, true)
      .exchange((_, response) => response);
  }
}
