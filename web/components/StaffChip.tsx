"use client";

import { useState, type ReactNode } from "react";
import type { Staff } from "@/lib/types";
import { useMemberPreview } from "./MemberPreview";
import styles from "./StaffChip.module.css";

export function StaffChip({
  staff,
  href,
  note,
  warning = false,
  onRemove,
  removeLabel,
  removeDisabled = false,
}: {
  staff: Pick<Staff, "id" | "name"> & { photo?: string | null };
  href?: string;
  note?: ReactNode;
  warning?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeDisabled?: boolean;
}) {
  const preview = useMemberPreview();
  const [failedPhoto, setFailedPhoto] = useState("");
  const photo = staff.photo || "";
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
            preview(staff);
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
          Array.from(staff.name.trim())[0] || "？"
        )}
      </span>
      <span className={styles.name}>{staff.name}</span>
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
          aria-label={removeLabel ?? `${staff.name}の配置を解除`}
          title={removeLabel ?? `${staff.name}の配置を解除`}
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
