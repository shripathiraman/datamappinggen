import { useCallback, useEffect, useLayoutEffect, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

/** Where the user put a card, by dataset id: from the top left of the plane, at 100%. */
type Moved = Record<string, { x: number; y: number }>;

const KEYS: Record<string, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const STEP = 20;
/** A press that moves less than this is a click. */
const SLACK = 4;

function read(key: string): Moved {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Moved;
  } catch {
    return {};
  }
}

/** A moved card keeps its place in its column, so the others stay where they are. */
function place(plane: HTMLElement, moved: Moved) {
  for (const card of plane.querySelectorAll<HTMLElement>("article")) {
    const at = moved[card.dataset.id!];
    const rank = card.offsetParent as HTMLElement;
    card.style.translate = at ? `${at.x - rank.offsetLeft - card.offsetLeft}px ${at.y - rank.offsetTop - card.offsetTop}px` : "";
  }
}

/** Fit to screen only sees the size of the plane, so that has to reach around the moved cards. */
function makeRoom(plane: HTMLElement, moved: Moved) {
  let [right, bottom] = [0, 0];
  for (const card of plane.querySelectorAll<HTMLElement>("article")) {
    const at = moved[card.dataset.id!];
    if (!at) continue;
    right = Math.max(right, at.x + card.offsetWidth);
    bottom = Math.max(bottom, at.y + card.offsetHeight);
  }
  const edge = parseFloat(getComputedStyle(plane).paddingLeft);
  plane.style.minWidth = right ? `${right + edge}px` : "";
  plane.style.minHeight = bottom ? `${bottom + edge}px` : "";
}

/**
 * US-2311: cards that the user drags by their header, or moves with Shift and the arrow keys. The
 * places are kept in this browser under `key`. Runs before `useZoom`, which opens the picture fitted.
 */
export function useMovedCards(planeRef: RefObject<HTMLElement | null>, key: string) {
  const [moved, setMoved] = useState(() => read(key));

  useLayoutEffect(() => {
    place(planeRef.current!, moved);
  }, [planeRef, moved]);
  // Only for the first fit; later ones ask for it.
  useLayoutEffect(() => makeRoom(planeRef.current!, read(key)), [planeRef, key]);

  useEffect(() => {
    try {
      if (Object.keys(moved).length > 0) localStorage.setItem(key, JSON.stringify(moved));
      else localStorage.removeItem(key);
    } catch {
      // not kept, still applies to this page view
    }
  }, [key, moved]);

  const move = useCallback((id: string, x: number, y: number) => {
    // Never past the top or the left, where scrolling can't reach.
    setMoved((was) => ({ ...was, [id]: { x: Math.max(0, x), y: Math.max(0, y) } }));
  }, []);

  /** Where a card is now, in the measure of `Moved`. */
  const placeOf = (card: Element) => {
    const plane = planeRef.current!;
    const [all, part] = [plane.getBoundingClientRect(), card.getBoundingClientRect()];
    const zoom = Number(plane.style.zoom);
    return { x: (part.left - all.left) / zoom, y: (part.top - all.top) / zoom, zoom };
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const head = e.currentTarget;
    const card = head.closest("article")!;
    const from = placeOf(card);
    const [startX, startY] = [e.clientX, e.clientY];
    const ends = new AbortController();
    let dragging = false;
    const onMove = (now: globalThis.PointerEvent) => {
      const [dx, dy] = [now.clientX - startX, now.clientY - startY];
      if (!dragging) {
        if (Math.hypot(dx, dy) < SLACK) return;
        dragging = true;
        // From here on the header gets the events, so the buttons in it don't see a click.
        head.setPointerCapture(now.pointerId);
        card.dataset.dragging = "true";
      }
      move(card.dataset.id!, from.x + dx / from.zoom, from.y + dy / from.zoom);
    };
    const onEnd = () => {
      ends.abort();
      delete card.dataset.dragging;
    };
    window.addEventListener("pointermove", onMove, ends);
    window.addEventListener("pointerup", onEnd, ends);
    window.addEventListener("pointercancel", onEnd, ends);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = KEYS[e.key];
    if (!step || !e.shiftKey) return;
    e.preventDefault(); // scrolls
    const card = e.currentTarget.closest("article")!;
    const { x, y } = placeOf(card);
    move(card.dataset.id!, x + step[0] * STEP, y + step[1] * STEP);
  };

  return {
    /** For the part of a card to drag it by. */
    handle: { onPointerDown, onKeyDown },
    /** After a card changed its size. */
    placeCards: useCallback(() => place(planeRef.current!, moved), [planeRef, moved]),
    makeRoom: () => makeRoom(planeRef.current!, moved),
    putBack: () => {
      setMoved({});
      makeRoom(planeRef.current!, {});
    },
  };
}
