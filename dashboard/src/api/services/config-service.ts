import type { HttpClient } from "../http-client";
import {
  ConfigAppliedSchema,
  ConfigDocSchema,
  ConfigSchemaSchema,
  type ConfigValue,
} from "../schemas";

export class ConfigService {
  constructor(private readonly http: HttpClient) {}

  schema(id: string, lang: string, signal?: AbortSignal) {
    return this.http
      .get()
      .uri((uri) => uri.path("/instances/{id}/config/schema").queryParam("lang", lang).build(id))
      .signal(signal)
      .retrieve()
      .body(ConfigSchemaSchema);
  }

  get(id: string, signal?: AbortSignal) {
    return this.http
      .get()
      .uri("/instances/{id}/config", id)
      .signal(signal)
      .retrieve()
      .body(ConfigDocSchema);
  }

  /** Applies `changes` if the config is still at `revision`; 409 otherwise. */
  update(id: string, revision: string, changes: Record<string, ConfigValue>) {
    return this.http
      .patch()
      .uri("/instances/{id}/config", id)
      .body({ revision, changes })
      .retrieve()
      .body(ConfigAppliedSchema);
  }
}
