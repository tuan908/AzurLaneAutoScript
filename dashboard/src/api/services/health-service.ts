import type { HttpClient } from "../http-client";
import { HealthDetailsSchema, HealthSchema } from "../schemas";

export class HealthService {
  constructor(private readonly http: HttpClient) {}

  health(signal?: AbortSignal) {
    return this.http.get().uri("/health").signal(signal).retrieve().body(HealthSchema);
  }

  details(signal?: AbortSignal) {
    return this.http
      .get()
      .uri("/health/details")
      .signal(signal)
      .retrieve()
      .body(HealthDetailsSchema);
  }
}
