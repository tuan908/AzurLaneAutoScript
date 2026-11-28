import type { HttpClient } from "../http-client";
import { PolicyAppliedSchema, RecoverySnapshotSchema, type PolicyUpdate } from "../schemas";

export class RecoveryService {
  constructor(private readonly http: HttpClient) {}

  snapshot(signal?: AbortSignal) {
    return this.http.get().uri("/recovery").signal(signal).retrieve().body(RecoverySnapshotSchema);
  }

  updatePolicy(changes: PolicyUpdate) {
    return this.http
      .patch()
      .uri("/recovery/policy")
      .body(changes)
      .retrieve()
      .body(PolicyAppliedSchema);
  }
}
