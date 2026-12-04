import type { CSSProperties } from "react";
import type { Room } from "@/lib/types";
import { venueHue } from "@/lib/venue-color";
import styles from "./VenueLabel.module.css";

export function VenueLabel({
  room,
  compact = false,
}: {
  room: Pick<Room, "id" | "name">;
  compact?: boolean;
}) {
  return (
    <span
      className={compact ? styles.label + " " + styles.compact : styles.label}
      title={compact ? room.name : undefined}
      data-venue-id={room.id}
      style={{ "--venue-hue": venueHue(room.id) } as CSSProperties}
    >
      <span className={styles.name}>{room.name}</span>
    </span>
  );
}
