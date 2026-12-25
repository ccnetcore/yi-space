import { useLayoutEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react';

const maxScale = 8;
const step = 1.25;

export function useImageZoom(width: number, height: number) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef({ left: 0, top: 0 });
  const [size, setSize] = useState({ width, height });
  const fit = Math.min(1, size.width / width, size.height / height);
  const minScale = fit / 4;
  const fitted = { scale: fit, left: 0, top: 0 };
  const [custom, setCustom] = useState<typeof fitted>();
  const view = custom ?? fitted;
  const canPan = view.scale > fit && (width * view.scale > size.width || height * view.scale > size.height);

  useLayoutEffect(() => {
    const element = viewport.current!;
    const resize = () => {
      const { width: clientWidth, height: clientHeight } = element.getBoundingClientRect();
      if (!clientWidth || !clientHeight) return;
      setSize({ width: clientWidth, height: clientHeight });
      setCustom(undefined);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width, height]);

  function position(scale: number, left: number, top: number) {
    const limitX = Math.max(0, (width * scale - size.width) / 2);
    const limitY = Math.max(0, (height * scale - size.height) / 2);
    return {
      scale,
      left: Math.max(-limitX, Math.min(limitX, left)),
      top: Math.max(-limitY, Math.min(limitY, top)),
    };
  }

  function zoom(factor: number, anchorX = 0, anchorY = 0) {
    setCustom((previous) => {
      const current = previous ?? fitted;
      const scale = Math.min(maxScale, Math.max(minScale, current.scale * factor));
      const ratio = scale / current.scale;
      return position(
        scale,
        anchorX + (current.left - anchorX) * ratio,
        anchorY + (current.top - anchorY) * ratio,
      );
    });
  }

  function pan(deltaX: number, deltaY: number) {
    if (!canPan) return;
    setCustom((current) => current && position(current.scale, current.left + deltaX, current.top + deltaY));
  }

  return {
    viewport,
    view,
    canPan,
    canZoomIn: view.scale < maxScale,
    canZoomOut: view.scale > minScale,
    zoomIn: () => zoom(step),
    zoomOut: () => zoom(1 / step),
    reset: () => setCustom(undefined),
    actualSize: () => setCustom({ scale: 1, left: 0, top: 0 }),
    pan,
    startDrag(event: PointerEvent<HTMLDivElement>) {
      if (!canPan || event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { left: event.clientX, top: event.clientY };
    },
    moveDrag(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      pan(event.clientX - drag.current.left, event.clientY - drag.current.top);
      drag.current = { left: event.clientX, top: event.clientY };
    },
    wheel(event: WheelEvent<HTMLDivElement>) {
      if (!event.deltaY) return;
      const rect = event.currentTarget.getBoundingClientRect();
      zoom(
        event.deltaY < 0 ? step : 1 / step,
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
      );
    },
  };
}
