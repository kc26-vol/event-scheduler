"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { Staff } from "@/lib/types";
import { formatMemberName } from "./client";
import styles from "./StaffChip.module.css";

export const MemberPreviewContext = createContext<
  ((person: Pick<Staff, "id" | "name">, sessionId?: number) => void) | null
>(null);

export function StaffChip({
  staff,
  sessionId,
  href,
  note,
  warning = false,
  onRemove,
  removeLabel,
  removeDisabled = false,
}: {
  staff: Pick<Staff, "id" | "name"> & { photo?: string | null };
  sessionId?: number;
  href?: string;
  note?: ReactNode;
  warning?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeDisabled?: boolean;
}) {
  const preview = useContext(MemberPreviewContext);
  const [failedPhoto, setFailedPhoto] = useState("");
  const photo = staff.photo || "";
  const name = formatMemberName(staff.name);
  const target = href ?? `/members/${staff.id}`;
  const profileLink =
    target === `/members/${staff.id}` && preview
      ? {
          "aria-haspopup": "dialog" as const,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            preview(staff, sessionId);
          },
        }
      : {};
  const content = (
    <>
      <span className={styles.icon} aria-hidden="true">
        {photo && photo !== failedPhoto ? (
          <img
            src={photo}
            alt=""
            loading="lazy"
            onError={() => setFailedPhoto(photo)}
          />
        ) : (
          Array.from(name)[0] || "？"
        )}
      </span>
      <span className={styles.name}>{name}</span>
      {note && <small className={styles.note}>{note}</small>}
    </>
  );

  if (onRemove) {
    return (
      <span className={styles.chip} data-warning={warning || undefined}>
        <a className={styles.link} href={target} {...profileLink}>
          {content}
        </a>
        <button
          type="button"
          className={styles.remove}
          aria-label={removeLabel ?? `${name}の配置を解除`}
          title={removeLabel ?? `${name}の配置を解除`}
          disabled={removeDisabled}
          onClick={onRemove}
        >
          ×
        </button>
      </span>
    );
  }

  return (
    <a
      className={styles.chip}
      href={target}
      {...profileLink}
      data-warning={warning || undefined}
    >
      {content}
    </a>
  );
}
