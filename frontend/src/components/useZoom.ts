import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";

const MIN = 0.1;
const MAX = 2;

/**
 * US-2305: zooms `plane` inside the scrolling `viewport`, and opens it fitted. The zoom is set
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
    // Less the borders. The viewport grows with the picture up to this height.
    const height = parseFloat(getComputedStyle(viewport).maxHeight) - 2;
    const share = Math.min((viewport.offsetWidth - 2) / plane.offsetWidth, height / plane.offsetHeight, 1);
    zoomTo(Math.floor(share * 100) / 100);
  }, [viewportRef, planeRef, zoomTo]);

  useLayoutEffect(fit, [fit]);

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

  return { zoom, zoomTo, fit };
}
