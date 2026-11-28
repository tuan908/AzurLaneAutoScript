import { describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useControllableState, type ChangeDetails } from "../use-controllable-state";

type Reason = "press";

describe("useControllableState", () => {
  it("owns the value from its default", async () => {
    const onChange = vi.fn();
    const { result, act } = await renderHook(() =>
      useControllableState<number, Reason>({ defaultValue: 1, onChange }),
    );
    await act(() => result.current[1](2, "press"));
    expect(result.current[0]).toBe(2);
    expect(onChange).toHaveBeenCalledWith(2, expect.objectContaining({ reason: "press" }));
  });

  it("leaves a controlled value to its owner", async () => {
    const { result, act } = await renderHook(() =>
      useControllableState<number, Reason>({ value: 1, defaultValue: 0 }),
    );
    await act(() => result.current[1](2, "press"));
    expect(result.current[0]).toBe(1);
  });

  it("drops a change its listener cancels", async () => {
    const { result, act } = await renderHook(() =>
      useControllableState<number, Reason>({
        defaultValue: 1,
        onChange: (_next, details: ChangeDetails<Reason>) => details.cancel(),
      }),
    );
    await act(() => result.current[1](2, "press"));
    expect(result.current[0]).toBe(1);
  });

  it("asks nothing for the value it already has", async () => {
    const onChange = vi.fn();
    const { result, act } = await renderHook(() =>
      useControllableState<number, Reason>({ defaultValue: 1, onChange }),
    );
    await act(() => result.current[1](1, "press"));
    expect(onChange).not.toHaveBeenCalled();
  });
});
