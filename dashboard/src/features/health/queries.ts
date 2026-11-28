import { queryOptions } from "@tanstack/react-query";

import { healthService, recoveryService } from "@/api/client";
import { queryKeys } from "@/api/query-keys";

export const healthQuery = () =>
  queryOptions({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => healthService.health(signal),
    staleTime: 10_000,
    refetchInterval: 15_000,
  });

export const healthDetailsQuery = () =>
  queryOptions({
    queryKey: queryKeys.healthDetails,
    queryFn: ({ signal }) => healthService.details(signal),
    staleTime: 5_000,
    refetchInterval: 10_000,
  });

export const recoveryQuery = () =>
  queryOptions({
    queryKey: queryKeys.recovery,
    queryFn: ({ signal }) => recoveryService.snapshot(signal),
    staleTime: 5_000,
    refetchInterval: 10_000,
  });
