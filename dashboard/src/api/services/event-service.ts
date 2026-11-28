import type { HttpClient } from "../http-client";

export class EventService {
  constructor(private readonly http: HttpClient) {}

  /** The raw server-sent event stream; the caller checks the status and reads the body. */
  open(signal: AbortSignal): Promise<Response> {
    return this.http
      .get()
      .uri("/events")
      .signal(signal)
      .exchange((_, response) => response);
  }
}
