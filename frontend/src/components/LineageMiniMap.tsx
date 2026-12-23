import { useEffect, useState, type RefObject } from "react";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** US-2305: all cards in small, with a frame around the part on screen. `drawn` changes when a card moves. */
export function LineageMiniMap({
  viewportRef,
  planeRef,
  zoom,
  drawn,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  planeRef: RefObject<HTMLElement | null>;
  zoom: number;
  drawn: unknown;
}) {
  const [cards, setCards] = useState<Box[]>([]);
  const [seen, setSeen] = useState<Box>({ x: 0, y: 0, width: 0, height: 0 });

  // In the size at 100%, so the cards stay put when the zoom changes.
  useEffect(() => {
    const [viewport, plane] = [viewportRef.current!, planeRef.current!];
    const boxOf = (el: Element): Box => {
      const [all, part] = [plane.getBoundingClientRect(), el.getBoundingClientRect()];
      return {
        x: (part.left - all.left) / zoom,
        y: (part.top - all.top) / zoom,
        width: part.width / zoom,
        height: part.height / zoom,
      };
    };
    setCards([...plane.querySelectorAll("article")].map(boxOf));
    const look = () => setSeen(boxOf(viewport));
    const observer = new ResizeObserver(look);
    observer.observe(viewport);
    viewport.addEventListener("scroll", look);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", look);
    };
  }, [viewportRef, planeRef, zoom, drawn]);

  const width = Math.max(...cards.map((c) => c.x + c.width));
  const height = Math.max(...cards.map((c) => c.y + c.height));
  // The frame ends where the picture does.
  const [left, right] = [Math.max(0, seen.x), Math.min(width, seen.x + seen.width)];
  const [top, bottom] = [Math.max(0, seen.y), Math.min(height, seen.y + seen.height)];
  return (
    cards.length > 0 && (
      <svg className="lin-map" role="img" aria-label="Mini-map" viewBox={`0 0 ${width} ${height}`}>
        {cards.map((c) => (
          <rect key={`${c.x}:${c.y}`} {...c} />
        ))}
        <rect className="lin-map__seen" x={left} y={top} width={right - left} height={bottom - top} />
      </svg>
    )
  );
}
