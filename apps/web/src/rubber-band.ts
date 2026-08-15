import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Rubber-band selection for a table of checkboxes.
 *
 * Arm on checkbox mousedown, move 4px+ to engage the band, mouseup commits.
 * A click without movement stays a plain toggle. The host owns selection
 * state; this hook only reports which ids the band covers.
 */
export type RubberBand = { left: number; top: number; width: number; height: number };

type Options = {
  /** Scrollable wrapper containing the checkboxes; the band's offset parent. */
  wrap: React.RefObject<HTMLElement | null>;
  /** Snapshot selectable rows (id → viewport rect) when a drag engages. */
  rects: () => Array<{ id: string; rect: DOMRect }>;
  /** Selection-setter: receives the final id set and direction on commit. */
  commit: (ids: Set<string>, checking: boolean) => void;
};

const ENGAGE = 4;

export function useRubberBandSelect({ wrap, rects, commit }: Options) {
  const [band, setBand] = useState<RubberBand | null>(null);
  const [armed, setArmed] = useState(false);

  // Mutable drag session. All fields are live values, not React state:
  // renders only happen for the band geometry and row selection.
  type Session = {
    origin: { x: number; y: number; checking: boolean } | null; // mousedown point
    drag: { x0: number; y0: number; x: number; y: number } | null; // engaged band corners
    checking: boolean; // direction fixed at engage time
    base: { left: number; top: number } | null; // wrap origin at engage time
    rects: Array<{ id: string; rect: DOMRect }>; // row snapshot at engage time
    ended: boolean; // drag finished; swallow its synthetic click
  };
  const session = useRef<Session>({
    origin: null,
    drag: null,
    checking: false,
    base: null,
    rects: [],
    ended: false,
  });

  // Latest callbacks without rebinding listeners.
  const refs = useRef({ wrap, rects, commit });
  refs.current = { wrap, rects, commit };
  const arm = useCallback((event: React.MouseEvent, isSelected: boolean) => {
    session.current.origin = { x: event.clientX, y: event.clientY, checking: !isSelected };
    session.current.ended = false;
    setArmed(true);
  }, []);

  const click = useCallback((id: string, toggle: (id: string) => void) => {
    const s = session.current;
    if (s.ended) {
      // The click synthesized right after a drag's mouseup toggles the row
      // under the pointer; the drag already set its state. Swallow once.
      s.ended = false;
      return;
    }
    toggle(id);
  }, []);

  useEffect(() => {
    if (!armed) return;
    const s = session.current;
    const hits = () => {
      const d = s.drag!;
      const x0 = Math.min(d.x0, d.x),
        x1 = Math.max(d.x0, d.x);
      const y0 = Math.min(d.y0, d.y),
        y1 = Math.max(d.y0, d.y);
      return new Set(
        s.rects
          .filter(
            ({ rect }) => rect.left < x1 && rect.right > x0 && rect.top < y1 && rect.bottom > y0,
          )
          .map(({ id }) => id),
      );
    };
    const paint = () => {
      const d = s.drag!;
      const w = refs.current.wrap.current!;
      setBand({
        left: Math.min(d.x0, d.x) - s.base!.left + w.scrollLeft,
        top: Math.min(d.y0, d.y) - s.base!.top,
        width: Math.abs(d.x - d.x0),
        height: Math.abs(d.y - d.y0),
      });
      refs.current.commit(hits(), s.checking);
    };
    const move = (event: MouseEvent) => {
      if (!s.drag) {
        const o = s.origin!;
        if (Math.abs(event.clientX - o.x) + Math.abs(event.clientY - o.y) < ENGAGE) return;
        window.getSelection()?.removeAllRanges();
        const w = refs.current.wrap.current!;
        s.rects = refs.current.rects();
        s.checking = o.checking;
        s.base = { left: w.getBoundingClientRect().left, top: w.getBoundingClientRect().top };
        s.drag = { x0: o.x, y0: o.y, x: event.clientX, y: event.clientY };
      }
      s.drag.x = event.clientX;
      s.drag.y = event.clientY;
      paint();
    };
    const up = () => {
      if (s.drag) {
        refs.current.commit(hits(), s.checking);
        s.ended = true;
      }
      s.origin = null;
      s.drag = null;
      s.rects = [];
      setArmed(false);
      setBand(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [armed]);

  return { band, armed, arm, click };
}
