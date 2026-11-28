import { useState } from "react";

// The state model of ui-sdk and Base UI: a component owns its state from `defaultValue`, or
// its parent owns it through `value`. Either way `onChange` hears each request first and can
// cancel it.

export type ChangeDetails<Reason extends string> = {
  reason: Reason;
  cancel: () => void;
};

export type Controllable<T, Reason extends string> = {
  value?: T | undefined;
  defaultValue: T;
  onChange?: ((next: T, details: ChangeDetails<Reason>) => void) | undefined;
};

export function useControllableState<T, Reason extends string>({
  value,
  defaultValue,
  onChange,
}: Controllable<T, Reason>) {
  const [own, setOwn] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : own;
  const request = (next: T, reason: Reason) => {
    if (Object.is(next, current)) return;
    let canceled = false;
    onChange?.(next, { reason, cancel: () => (canceled = true) });
    if (!canceled && !controlled) setOwn(next);
  };
  return [current, request] as const;
}
