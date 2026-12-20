import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRubberBandSelect } from "./rubber-band";

// jsdom layouts are all zeros, so row rects are supplied explicitly and the
// band math is driven by pointer coordinates alone.

const rows = [
  { id: "row_a", rect: new DOMRect(0, 0, 100, 20) },
  { id: "row_b", rect: new DOMRect(0, 20, 100, 20) },
];

const move = (x: number, y: number) =>
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y }));
const up = () => window.dispatchEvent(new MouseEvent("mouseup"));
const scroll = () => window.dispatchEvent(new Event("scroll"));

function setup() {
  const wrap = document.createElement("div");
  document.body.appendChild(wrap);
  const commit = vi.fn();
  const toggle = vi.fn();
  const { result } = renderHook(() =>
    useRubberBandSelect({
      wrap: { current: wrap },
      rects: () => rows,
      commit,
    }),
  );
  const arm = (x: number, y: number) =>
    act(() => {
      result.current.arm({ clientX: x, clientY: y } as React.MouseEvent, false);
    });
  return { result, commit, toggle, arm, wrap };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("useRubberBandSelect", () => {
  it("keeps a motionless press as a plain toggle", () => {
    const { result, commit, toggle, arm } = setup();
    arm(10, 5);
    act(() => {
      up();
    });
    act(() => {
      result.current.click("row_a", toggle);
    });
    expect(toggle).toHaveBeenCalledWith("row_a");
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.band).toBeNull();
  });

  it("engages after 4px and commits the intersecting rows", () => {
    const { result, commit, arm } = setup();
    arm(10, 25);
    act(() => {
      move(12, 26);
    });
    // Still under the engage threshold: no band yet.
    expect(result.current.band).toBeNull();

    act(() => {
      move(50, 28);
    });
    expect(result.current.band).toEqual({ left: 10, top: 25, width: 40, height: 3 });
    expect(commit).toHaveBeenCalledWith(new Set(["row_b"]), true);

    act(() => {
      move(50, 5);
    });
    expect(commit).toHaveBeenLastCalledWith(new Set(["row_a", "row_b"]), true);
    expect(result.current.band).toEqual({ left: 10, top: 5, width: 40, height: 20 });

    act(() => {
      up();
    });
    expect(commit).toHaveBeenLastCalledWith(new Set(["row_a", "row_b"]), true);
    expect(result.current.band).toBeNull();
  });

  it("swallows exactly one synthetic click after a drag", () => {
    const { result, commit, toggle, arm } = setup();
    arm(10, 25);
    act(() => {
      move(50, 28);
      up();
    });
    expect(commit).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.click("row_b", toggle);
    });
    expect(toggle).not.toHaveBeenCalled();
    act(() => {
      result.current.click("row_b", toggle);
    });
    expect(toggle).toHaveBeenCalledWith("row_b");
  });

  it("does not swallow a later keyboard toggle when a drag ends off the checkbox", async () => {
    const { result, toggle, arm } = setup();
    arm(10, 25);
    act(() => {
      move(50, 28);
      up();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    act(() => {
      result.current.click("row_b", toggle);
    });
    expect(toggle).toHaveBeenCalledWith("row_b");
  });
  it("clears the text selection when the band engages", () => {
    const selection = window.getSelection();
    expect(selection).not.toBeNull();
    const clear = vi.spyOn(selection!, "removeAllRanges");
    const { arm } = setup();
    arm(10, 25);
    act(() => {
      move(50, 28);
    });
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("positions the band in a vertically scrolled wrapper", () => {
    const { result, arm, wrap } = setup();
    wrap.scrollTop = 500;
    arm(10, 5);
    act(() => {
      move(50, 8);
    });
    expect(result.current.band).toEqual({ left: 10, top: 505, width: 40, height: 3 });
  });

  it("re-commits when the page scrolls mid-drag", () => {
    const { commit, arm } = setup();
    arm(10, 25);
    act(() => {
      move(50, 28);
    });
    expect(commit).toHaveBeenCalledTimes(1);
    act(() => {
      scroll();
    });
    expect(commit).toHaveBeenCalledTimes(2);
  });
});
