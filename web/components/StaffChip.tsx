"use client";

import { useState, type ReactNode } from "react";
import type { Staff } from "@/lib/types";
import styles from "./StaffChip.module.css";

export function StaffChip({
  staff,
  note,
}: {
  staff: Pick<Staff, "id" | "name" | "photo">;
  note?: ReactNode;
}) {
  const [failedPhoto, setFailedPhoto] = useState("");
  return (
    <a className={styles.chip} href={`/members/${staff.id}`}>
      <span className={styles.icon} aria-hidden="true">
        {staff.photo && staff.photo !== failedPhoto ? (
          <img
            src={staff.photo}
            alt=""
            loading="lazy"
            onError={() => setFailedPhoto(staff.photo)}
          />
        ) : (
          Array.from(staff.name.trim())[0] || "？"
        )}
      </span>
      <span className={styles.name}>{staff.name}</span>
      {note && <small className={styles.note}>{note}</small>}
    </a>
  );
}
