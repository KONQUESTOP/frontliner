// Drag-to-scroll for a horizontal strip (the Battle Pass reward track): a
// mouse or pen drag scrolls it 1:1 and lets go with some momentum, a vertical
// wheel scrolls it sideways, and a drag never counts as a click on a card.
// Touch keeps the browser's own scrolling.

/** Pixels a press may move before it is a drag rather than a click. */
const DRAG_THRESHOLD = 5;
/** Velocity kept per 16 ms frame of momentum. */
const FRICTION = 0.94;
/** Below this speed (px/ms) momentum stops. */
const MIN_SPEED = 0.02;

function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Makes `el` drag-scrollable. Returns a function that undoes it. */
export function attachDragScroll(el: HTMLElement): () => void {
  let pointerId: number | null = null;
  let startX = 0;
  let startLeft = 0;
  let dragging = false;
  let lastX = 0;
  let lastT = 0;
  let velocity = 0; // px/ms, in scrollLeft direction
  let raf = 0;
  let suppressClick = false;

  const prevCursor = el.style.cursor;
  el.style.cursor = "grab";

  const stopMomentum = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const momentum = () => {
    let prev = performance.now();
    const step = (now: number) => {
      const dt = Math.min(now - prev, 50);
      prev = now;
      velocity *= FRICTION ** (dt / 16);
      const before = el.scrollLeft;
      el.scrollLeft += velocity * dt;
      // Stopped, or hit an end.
      if (Math.abs(velocity) < MIN_SPEED || el.scrollLeft === before) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };

  const endDrag = () => {
    if (pointerId !== null && el.hasPointerCapture?.(pointerId))
      el.releasePointerCapture(pointerId);
    pointerId = null;
    el.style.cursor = "grab";
    el.style.userSelect = "";
  };

  const onDown = (e: PointerEvent) => {
    stopMomentum();
    if (e.pointerType === "touch" || e.button !== 0) return;
    pointerId = e.pointerId;
    startX = lastX = e.clientX;
    startLeft = el.scrollLeft;
    lastT = e.timeStamp;
    velocity = 0;
    dragging = false;
    suppressClick = false;
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    // Let go outside the strip before it became a drag (no capture yet, so
    // no pointerup here): a later hover must not scroll it.
    if ((e.buttons & 1) === 0) {
      endDrag();
      dragging = false;
      return;
    }
    const dx = e.clientX - startX;
    if (!dragging) {
      if (Math.abs(dx) <= DRAG_THRESHOLD) return;
      // Now a drag: capture so it keeps going outside the strip. Done only
      // here so a plain click still lands on the card under it.
      dragging = true;
      suppressClick = true;
      el.setPointerCapture?.(e.pointerId);
      el.style.cursor = "grabbing";
      el.style.userSelect = "none";
      getSelection()?.removeAllRanges();
    }
    el.scrollLeft = startLeft - dx;
    const dt = e.timeStamp - lastT;
    if (dt > 0) {
      const v = -(e.clientX - lastX) / dt;
      // Smoothed so one jittery sample doesn't decide the throw.
      velocity = velocity * 0.6 + v * 0.4;
    }
    lastX = e.clientX;
    lastT = e.timeStamp;
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    const wasDragging = dragging;
    // A pause before letting go means no throw.
    const idle = e.timeStamp - lastT > 80;
    endDrag();
    dragging = false;
    // The click (if any) follows this pointerup in the same task; after it, a
    // keyboard Enter on a card must not be swallowed.
    if (wasDragging) setTimeout(() => (suppressClick = false), 0);
    if (wasDragging && !idle && !prefersReducedMotion()) momentum();
  };

  const onCancel = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    endDrag();
    dragging = false;
  };

  // Capture phase: runs before the card's own click handler.
  const onClick = (e: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const onWheel = (e: WheelEvent) => {
    stopMomentum();
    if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    const max = el.scrollWidth - el.clientWidth;
    if (max <= 0) return;
    // At an end, let the wheel scroll the page instead.
    if (
      (e.deltaY < 0 && el.scrollLeft <= 0) ||
      (e.deltaY > 0 && el.scrollLeft >= max - 1)
    )
      return;
    const scale =
      e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1;
    el.scrollLeft += e.deltaY * scale;
    e.preventDefault();
  };

  // No text selection or native image drag from a press on the strip.
  const onSelectStart = (e: Event) => {
    if (pointerId !== null) e.preventDefault();
  };
  const onDragStart = (e: Event) => e.preventDefault();

  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onCancel);
  el.addEventListener("lostpointercapture", onCancel);
  el.addEventListener("click", onClick, true);
  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("selectstart", onSelectStart);
  el.addEventListener("dragstart", onDragStart);

  return () => {
    stopMomentum();
    endDrag();
    el.style.cursor = prevCursor;
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onCancel);
    el.removeEventListener("lostpointercapture", onCancel);
    el.removeEventListener("click", onClick, true);
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("selectstart", onSelectStart);
    el.removeEventListener("dragstart", onDragStart);
  };
}
