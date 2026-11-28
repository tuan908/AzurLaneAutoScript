import type { HttpClient } from "../http-client";
import { InstancesSchema, InstanceStatusSchema, LogChunkSchema, TasksSchema } from "../schemas";

export type InstanceAction = "start" | "stop" | "restart";

export class InstanceService {
  constructor(private readonly http: HttpClient) {}

  async list(signal?: AbortSignal) {
    const { instances } = await this.http
      .get()
      .uri("/instances")
      .signal(signal)
      .retrieve()
      .body(InstancesSchema);
    return instances;
  }

  get(id: string, signal?: AbortSignal) {
    return this.http
      .get()
      .uri("/instances/{id}", id)
      .signal(signal)
      .retrieve()
      .body(InstanceStatusSchema);
  }

  /** New profile `id`, copied from profile `source` or from the defaults when null. */
  create(id: string, source: string | null) {
    return this.http
      .post()
      .uri("/instances")
      .body({ id, source })
      .retrieve()
      .body(InstanceStatusSchema);
  }

  command(id: string, action: InstanceAction) {
    return this.http
      .post()
      .uri("/instances/{id}/{action}", id, action)
      .retrieve()
      .body(InstanceStatusSchema);
  }

  tasks(id: string, signal?: AbortSignal) {
    return this.http
      .get()
      .uri("/instances/{id}/tasks", id)
      .signal(signal)
      .retrieve()
      .body(TasksSchema);
  }

  logs(id: string, after = 0, limit = 2000, signal?: AbortSignal) {
    return this.http
      .get()
      .uri((uri) =>
        uri
          .path("/instances/{id}/logs")
          .queryParam("after", after)
          .queryParam("limit", limit)
          .build(id),
      )
      .signal(signal)
      .retrieve()
      .body(LogChunkSchema);
  }
}
