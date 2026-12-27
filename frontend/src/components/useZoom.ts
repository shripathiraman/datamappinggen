import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";

const MIN = 0.1;
const MAX = 2;
/** From here the text can be read, and the buttons are at least 24 px high (WCAG 2.5.8). */
export const READABLE = 0.8;
const MARGIN = 16;

/**
 * US-2305: zooms `plane` inside the scrolling `viewport` and opens it fitted, but never too small
 * to read: then it opens on the highlighted column or the starting card, or at the top left. The zoom is set
 * straight on the element (ADR-0009), so a step doesn't wait for the lines to be drawn again.
 */
export function useZoom(viewportRef: RefObject<HTMLElement | null>, planeRef: RefObject<HTMLElement | null>) {
  const [zoom, setZoom] = useState(1);

  /** What is under the pointer stays there; without one, what is in the middle. */
  const zoomTo = useCallback(
    (wanted: number, pointer?: { clientX: number; clientY: number }) => {
      const [viewport, plane] = [viewportRef.current!, planeRef.current!];
      const next = Math.min(MAX, Math.max(MIN, wanted));
      const box = viewport.getBoundingClientRect();
      const x = pointer?.clientX ?? box.left + box.width / 2;
      const y = pointer?.clientY ?? box.top + box.height / 2;
      const before = plane.getBoundingClientRect();
      const ratio = next / Number(plane.style.zoom || 1);
      plane.style.zoom = String(next);
      plane.style.setProperty("--zoom", String(next)); // keeps the focus ring visible when small
      const after = plane.getBoundingClientRect();
      viewport.scrollBy(after.left + (x - before.left) * ratio - x, after.top + (y - before.top) * ratio - y);
      setZoom(next);
    },
    [viewportRef, planeRef],
  );

  const fit = useCallback(() => {
    const [viewport, plane] = [viewportRef.current!, planeRef.current!];
    const share = Math.min(viewport.offsetWidth / plane.offsetWidth, viewport.offsetHeight / plane.offsetHeight, 1);
    zoomTo(Math.floor(share * 100) / 100);
  }, [viewportRef, planeRef, zoomTo]);

  const open = useCallback(() => {
    fit();
    const [viewport, plane] = [viewportRef.current!, planeRef.current!];
    if (Number(plane.style.zoom) >= READABLE) return;
    zoomTo(READABLE);
    viewport.scrollTo(0, 0);
    const target = (plane.querySelector('.lin-col[aria-pressed="true"]') ?? plane.querySelector("[data-start]"))?.getBoundingClientRect();
    if (!target) return;
    const box = viewport.getBoundingClientRect();
    const above = Math.max((box.height - target.height) / 2, MARGIN); // a card taller than the box shows its top
    viewport.scrollBy(target.left + target.width / 2 - box.left - box.width / 2, target.top - box.top - above);
  }, [viewportRef, planeRef, zoomTo, fit]);

  useLayoutEffect(open, [open]);

  // React's own wheel handler can't keep the browser from zooming the whole page.
  useEffect(() => {
    const viewport = viewportRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomTo(Number(planeRef.current!.style.zoom) * Math.exp(-e.deltaY / 500), e);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [viewportRef, planeRef, zoomTo]);

  return { zoom, zoomTo, fit, open };
}
