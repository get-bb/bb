import { useLayoutEffect, useRef, type ReactNode } from "react";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";

const HEADER_HEIGHT_VARIABLE = "--bb-glass-header-height";

export function NativeGlassHeaderOverlay({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const host = overlay?.parentElement;
    if (!enabled || overlay === null || host === null || host === undefined) {
      return;
    }
    const previousPosition = host.style.position;
    if (getComputedStyle(host).position === "static") {
      host.style.position = "relative";
    }
    const stop = observeSharedResize(overlay, {
      read: () => overlay.getBoundingClientRect().height,
      write: (height) => {
        host.style.setProperty(HEADER_HEIGHT_VARIABLE, `${height}px`);
      },
    });
    return () => {
      stop();
      host.style.removeProperty(HEADER_HEIGHT_VARIABLE);
      host.style.position = previousPosition;
    };
  }, [enabled]);
  if (!enabled) return <>{children}</>;
  return (
    <div
      ref={overlayRef}
      data-native-glass-header=""
      className="pointer-events-none absolute inset-x-0 top-0 z-20 *:pointer-events-auto"
    >
      <div
        aria-hidden
        className="pointer-events-none! absolute inset-x-0 top-0 -bottom-6 bg-background/60 backdrop-blur-sm [mask-image:linear-gradient(to_bottom,black_60%,transparent)]"
      />
      {children}
    </div>
  );
}
