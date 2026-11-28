import { describe, expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useUrlState } from "../use-url-state";

function setup(initial: string) {
  const writes: string[] = [];
  return {
    writes,
    hook: renderHook((url: string = initial) => useUrlState(url, (next) => writes.push(next)), {
      initialProps: initial,
    }),
  };
}

describe("useUrlState", () => {
  it("shows a change before the URL has it, and writes it", async () => {
    const { writes, hook } = setup("");
    const { result, act } = await hook;
    await act(() => result.current[1]("ab"));
    expect(result.current[0]).toBe("ab");
    expect(writes).toEqual(["ab"]);
  });

  it("ignores its own writes arriving late", async () => {
    const { hook } = setup("");
    const { result, act, rerender } = await hook;
    await act(() => result.current[1]("a"));
    await act(() => result.current[1]("ab"));
    await rerender("a");
    expect(result.current[0]).toBe("ab");
    await rerender("ab");
    expect(result.current[0]).toBe("ab");
  });

  it("takes a value something else put in the URL", async () => {
    const { hook } = setup("x");
    const { result, act, rerender } = await hook;
    await act(() => result.current[1]("xy"));
    await rerender("");
    expect(result.current[0]).toBe("");
  });
});
