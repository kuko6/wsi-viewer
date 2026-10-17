import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

// One 26px --row-height row on the 30px list pitch (2px margin above and
// below; flex column rows, so the margins do not collapse).
const VIRTUAL_ROW_HEIGHT = 30;
// Outside an inspector, or when the inspector has almost no room left, the
// list still shows this many rows.
const VIRTUAL_MIN_ROWS = 8;
const VIRTUAL_OVERSCAN = 5;

// How tall the list may be inside its inspector: the room left when the
// inspector card is at its maximum height (its dock), minus everything in
// the card that is not the scrolling body, minus what sits above the list in
// that body. A long list then grows the card to its maximum instead of
// stopping at a fixed number of rows; anything below it is reached by
// scrolling the body.
function availableListHeight(scroller: HTMLElement): number | null {
  const body = scroller.closest<HTMLElement>(".minimal-tool-body");
  const card = scroller.closest<HTMLElement>(".minimal-tool-surface");
  const dock = card?.parentElement;
  if (!body || !card || !dock) return null;
  const outsideBody = card.offsetHeight - body.offsetHeight;
  const aboveList =
    scroller.getBoundingClientRect().top -
    body.getBoundingClientRect().top +
    body.scrollTop;
  const bodyPadding = parseFloat(getComputedStyle(body).paddingBottom) || 0;
  return dock.clientHeight - outsideBody - aboveList - bodyPadding;
}

export function VirtualAnnotationList<Item>(props: {
  items: readonly Item[];
  selectedAnnotationId: string | null;
  getId: (item: Item) => string;
  renderRow: (item: Item) => ReactNode;
  label: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [maxHeight, setMaxHeight] = useState(
    VIRTUAL_ROW_HEIGHT * VIRTUAL_MIN_ROWS,
  );
  const { getId, items, selectedAnnotationId } = props;
  const viewportHeight = Math.min(
    maxHeight,
    Math.max(1, items.length) * VIRTUAL_ROW_HEIGHT,
  );

  // Re-measured when the window (the dock) or the card changes size, for
  // example when the selected annotation's details appear below the list.
  // Shrinking the list resizes the card again but yields the same result,
  // so this settles after one pass.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const measure = () => {
      const available = availableListHeight(scroller);
      if (available === null) return;
      const next = Math.max(
        VIRTUAL_ROW_HEIGHT * VIRTUAL_MIN_ROWS,
        Math.floor(available),
      );
      setMaxHeight((current) => (current === next ? current : next));
    };
    measure();
    const card = scroller.closest(".minimal-tool-surface");
    const dock = card?.parentElement;
    const observer = new ResizeObserver(measure);
    if (card) observer.observe(card);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!selectedAnnotationId || !scrollerRef.current) return;
    const index = items.findIndex((item) => getId(item) === selectedAnnotationId);
    if (index < 0) return;
    const scroller = scrollerRef.current;
    const rowTop = index * VIRTUAL_ROW_HEIGHT;
    if (rowTop < scroller.scrollTop || rowTop + VIRTUAL_ROW_HEIGHT > scroller.scrollTop + viewportHeight) {
      scroller.scrollTop = Math.max(0, rowTop - viewportHeight / 2);
      setScrollTop(scroller.scrollTop);
    }
  }, [getId, items, selectedAnnotationId, viewportHeight]);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const maximum = Math.max(0, items.length * VIRTUAL_ROW_HEIGHT - viewportHeight);
    if (scroller.scrollTop > maximum) {
      scroller.scrollTop = maximum;
      setScrollTop(maximum);
    }
  }, [items.length, viewportHeight]);
  const first = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
  const last = Math.min(
    items.length,
    Math.ceil((scrollTop + viewportHeight) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN,
  );
  return (
    <div
      ref={scrollerRef}
      className="minimal-annotation-virtual-scroller"
      aria-label={props.label}
      style={{ height: viewportHeight }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <ul className="minimal-annotation-list-rows">
        {first > 0 && <li className="virtual-spacer" style={{ height: first * VIRTUAL_ROW_HEIGHT }} aria-hidden="true" />}
        {items.slice(first, last).map(props.renderRow)}
        {last < items.length && (
          <li className="virtual-spacer" style={{ height: (items.length - last) * VIRTUAL_ROW_HEIGHT }} aria-hidden="true" />
        )}
      </ul>
    </div>
  );
}
