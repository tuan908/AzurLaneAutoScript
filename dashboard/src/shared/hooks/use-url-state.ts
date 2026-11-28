import { useState } from "react";

// A value kept in the URL, for a control that must not wait for navigation: it shows each
// change at once, writes it to the URL, and takes the URL's value only when something else
// changed it, like Back or a link. ui-sdk asks for this in "Control the Value".
export function useUrlState<T>(urlValue: T, write: (next: T) => void) {
  const [state, setState] = useState({ value: urlValue, seen: urlValue, pending: [] as T[] });
  let current = state;
  if (state.pending.length > 0 && Object.is(urlValue, state.value)) {
    current = { value: urlValue, seen: urlValue, pending: [] };
  } else if (!Object.is(state.seen, urlValue)) {
    // One of our own writes arriving late is not news; anything else came from outside
    const ours = state.pending.findIndex((p) => Object.is(p, urlValue));
    current =
      ours >= 0
        ? { ...state, seen: urlValue, pending: state.pending.slice(ours + 1) }
        : { value: urlValue, seen: urlValue, pending: [] };
  }
  if (current !== state) setState(current);
  const set = (next: T) => {
    setState((s) =>
      Object.is(next, s.value) ? s : { ...s, value: next, pending: [...s.pending, next] },
    );
    write(next);
  };
  return [current.value, set] as const;
}
