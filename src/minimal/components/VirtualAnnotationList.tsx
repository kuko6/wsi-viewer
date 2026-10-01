import { useEffect, useRef, useState, type ReactNode } from "react";

const VIRTUAL_ROW_HEIGHT = 34;
const VIRTUAL_VIEWPORT_HEIGHT = 240;
const VIRTUAL_OVERSCAN = 5;

export function VirtualAnnotationList<Item>(props: {
  items: readonly Item[];
  selectedAnnotationId: string | null;
  getId: (item: Item) => string;
  renderRow: (item: Item) => ReactNode;
  label: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const { getId, items, selectedAnnotationId } = props;
  useEffect(() => {
    if (!selectedAnnotationId || !scrollerRef.current) return;
    const index = items.findIndex((item) => getId(item) === selectedAnnotationId);
    if (index < 0) return;
    const scroller = scrollerRef.current;
    const rowTop = index * VIRTUAL_ROW_HEIGHT;
    if (rowTop < scroller.scrollTop || rowTop + VIRTUAL_ROW_HEIGHT > scroller.scrollTop + VIRTUAL_VIEWPORT_HEIGHT) {
      scroller.scrollTop = Math.max(0, rowTop - VIRTUAL_VIEWPORT_HEIGHT / 2);
      setScrollTop(scroller.scrollTop);
    }
  }, [getId, items, selectedAnnotationId]);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const maximum = Math.max(0, items.length * VIRTUAL_ROW_HEIGHT - VIRTUAL_VIEWPORT_HEIGHT);
    if (scroller.scrollTop > maximum) {
      scroller.scrollTop = maximum;
      setScrollTop(maximum);
    }
  }, [items.length]);
  const first = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
  const last = Math.min(
    items.length,
    Math.ceil((scrollTop + VIRTUAL_VIEWPORT_HEIGHT) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN,
  );
  return (
    <div
      ref={scrollerRef}
      className="minimal-annotation-virtual-scroller"
      aria-label={props.label}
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

