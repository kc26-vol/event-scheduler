"use client";
import {
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";

function isBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const rect = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX >= rect.right ||
    event.clientY < rect.top ||
    event.clientY >= rect.bottom
  );
}

export function Dialog({
  children,
  className,
  close,
  dismissOnBackdrop = false,
  revealTrigger = false,
  title,
}: {
  children: ReactNode;
  className?: string;
  close: () => void;
  dismissOnBackdrop?: boolean;
  revealTrigger?: boolean;
  title: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (revealTrigger && trigger instanceof HTMLElement)
        requestAnimationFrame(() => {
          if (document.activeElement === trigger)
            trigger.scrollIntoView({
              block: "nearest",
              inline: "nearest",
              behavior: "instant",
            });
        });
    };
  }, [revealTrigger]);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onPointerDown={(event) => {
        pressedBackdrop.current =
          dismissOnBackdrop &&
          event.isPrimary &&
          event.button === 0 &&
          isBackdrop(event);
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && isBackdrop(event)) close();
        pressedBackdrop.current = false;
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      {children}
    </dialog>
  );
}
