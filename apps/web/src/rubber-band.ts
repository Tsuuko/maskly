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
    // Scroll positions at engage time anchor the row snapshot in the wrapper's
    // scrollable content space.
    baseScroll: { pageY: number; wrapX: number; wrapY: number };
    rects: Array<{ id: string; rect: DOMRect }>; // row snapshot at engage time
    ended: boolean; // drag finished; swallow its synthetic click
  };
  const session = useRef<Session>({
    origin: null,
    drag: null,
    checking: false,
    baseScroll: { pageY: 0, wrapX: 0, wrapY: 0 },
    rects: [],
    ended: false,
  });

  // Latest callbacks without rebinding listeners.
  const refs = useRef({ wrap, rects, commit });
  useEffect(() => {
    refs.current = { wrap, rects, commit };
  }, [wrap, rects, commit]);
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
    // Band corners in document space: the origin is pinned where the pointer
    // pressed; the end follows the pointer through scrolls, so scrolling
    // extends the band (and selection) instead of sliding it.
    const docBand = () => {
      const d = s.drag!;
      const wrapper = refs.current.wrap.current;
      const scrollX = wrapper?.scrollLeft ?? 0;
      const scrollY = wrapper?.scrollTop ?? 0;
      return {
        x0: Math.min(d.x0 + s.baseScroll.wrapX, d.x + scrollX),
        x1: Math.max(d.x0 + s.baseScroll.wrapX, d.x + scrollX),
        y0: Math.min(
          d.y0 + s.baseScroll.pageY + s.baseScroll.wrapY,
          d.y + window.scrollY + scrollY,
        ),
        y1: Math.max(
          d.y0 + s.baseScroll.pageY + s.baseScroll.wrapY,
          d.y + window.scrollY + scrollY,
        ),
      };
    };
    const hits = () => {
      const { x0, x1, y0, y1 } = docBand();
      return new Set(
        s.rects
          .filter(({ rect }) => {
            // Snapshot rects were captured at engage time; lift them into
            // document space with the same engage-time scroll anchors.
            const top = rect.top + s.baseScroll.pageY + s.baseScroll.wrapY;
            const left = rect.left + s.baseScroll.wrapX;
            return left < x1 && left + rect.width > x0 && top < y1 && top + rect.height > y0;
          })
          .map(({ id }) => id),
      );
    };
    const paint = () => {
      // Project document/content-space coordinates into the wrapper's content box.
      const { x0, y0, x1, y1 } = docBand();
      const w = refs.current.wrap.current!;
      const box = w.getBoundingClientRect();
      const wrapTopInDoc = box.top + window.scrollY;
      setBand({
        left: x0 - box.left,
        top: y0 - wrapTopInDoc,
        width: x1 - x0,
        height: y1 - y0,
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
        s.baseScroll = {
          pageY: window.scrollY,
          wrapX: w.scrollLeft,
          wrapY: w.scrollTop,
        };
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
        // The synthetic click from this mouseup fires in the same task. A drag
        // that ends on another element never fires one, so clear the flag after
        // it instead of swallowing the next keyboard toggle.
        window.setTimeout(() => {
          s.ended = false;
        }, 0);
      }
      s.origin = null;
      s.drag = null;
      s.rects = [];
      setArmed(false);
      setBand(null);
    };
    // Re-evaluate on scroll too: pointer may hold still while the page moves.
    const onScroll = () => {
      if (s.drag) paint();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
    };
  }, [armed]);

  return { band, armed, arm, click };
}

/** Shared table selection state for checkbox toggles and rubber-band drags. */
export function useTableSelection(wrap: React.RefObject<HTMLElement | null>) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const base = useRef<Set<string>>(new Set());
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const {
    arm: bandArm,
    click: bandClick,
    band,
    armed,
  } = useRubberBandSelect({
    wrap,
    rects: () =>
      [
        ...(wrap.current?.querySelectorAll<HTMLInputElement>(
          '[role="row"] input[type="checkbox"]',
        ) ?? []),
      ]
        .map((checkbox) => ({
          id: checkbox.closest<HTMLElement>("[data-id]")?.dataset.id,
          rect: checkbox.getBoundingClientRect(),
        }))
        .filter((row): row is { id: string; rect: DOMRect } => !!row.id),
    commit: (ids, checking) =>
      setSelected((current) => {
        const next = new Set(base.current);
        for (const id of ids) {
          if (checking) next.add(id);
          else next.delete(id);
        }
        // Pointer moves inside an unchanged band must not re-render every row.
        if (next.size === current.size && [...next].every((id) => current.has(id))) return current;
        return next;
      }),
  });
  const arm = useCallback(
    (event: React.MouseEvent, id: string) => {
      base.current = new Set(selectedRef.current);
      bandArm(event, selectedRef.current.has(id));
    },
    [bandArm],
  );
  const click = useCallback(
    (id: string) => {
      bandClick(id, toggle);
    },
    [bandClick, toggle],
  );
  return { selected, setSelected, arm, click, band, armed };
}
