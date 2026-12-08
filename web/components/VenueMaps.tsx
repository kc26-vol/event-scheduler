import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Room, VenueMap } from "@/lib/types";
import { Dialog } from "./Dialog";
import { VenueLabel } from "./VenueLabel";

// Floor plans use titles such as "OSSJ F5 layout", "5F" or "5階".
function matchesFloor(title: string, floor: number) {
  if (!floor) return false;
  const labels = title
    .normalize("NFKC")
    .matchAll(
      /(?<![a-z0-9])(?:地下\s*(\d+)\s*階|B(\d+)F?|F(\d+)|(\d+)\s*(?:F|階))(?![a-z0-9])/gi,
    );
  return Array.from(labels).some(
    ([, basement, b, f, level]) =>
      (basement || b ? -Number(basement || b) : Number(f || level)) === floor,
  );
}

export function VenueMaps({
  rooms,
  maps,
}: {
  rooms: Room[];
  maps: VenueMap[];
}) {
  const params = useSearchParams();
  const room = rooms.find((r) => String(r.id) === params.get("room"));
  const [expanded, setExpanded] = useState<number | null>(null);
  const selected = maps.find((m) => m.id === expanded);
  const ordered = room
    ? [...maps].sort(
        (a, b) =>
          Number(matchesFloor(b.title, room.floor)) -
          Number(matchesFloor(a.title, room.floor)),
      )
    : maps;
  const rosterQuery = new URLSearchParams();
  for (const key of ["date", "from"]) {
    const value = params.get(key);
    if (value) rosterQuery.set(key, value);
  }
  return (
    <section>
      {room && (
        <>
          <h2>
            <VenueLabel room={room} />
          </h2>
          <p>
            <a
              href={`/rooms/${room.id}/roster${rosterQuery.size ? "?" + rosterQuery : ""}`}
            >
              この会場の担当表
            </a>
          </p>
        </>
      )}
      {ordered.map((m) => (
        <figure key={m.id}>
          <figcaption>{m.title}</figcaption>
          {m.image ? (
            <button
              type="button"
              className="map-thumbnail"
              aria-label={m.title + "を拡大"}
              onClick={() => setExpanded(m.id)}
            >
              <img src={m.image} alt={m.title} />
            </button>
          ) : (
            <p>地図画像がありません。</p>
          )}
        </figure>
      ))}
      {!maps.length && <p>会場地図はまだ登録されていません。</p>}
      {selected && (
        <Dialog
          title={selected.title}
          close={() => setExpanded(null)}
          dismissOnBackdrop
          className="map-dialog"
        >
          <button className="light" onClick={() => setExpanded(null)}>
            閉じる
          </button>
          <img src={selected.image} alt={selected.title} />
        </Dialog>
      )}
    </section>
  );
}
