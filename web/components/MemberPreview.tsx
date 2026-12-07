"use client";

import { useRef, useState, type ReactNode } from "react";
import type { Schedule } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { api } from "./client";
import { MemberPreviewContext } from "./StaffChip";
import { MemberDialog, MemberProfileBody } from "./MemberDirectory";

type Person = Pick<Staff, "id" | "name"> & { sessionId?: number };
export function MemberPreviewProvider({
  children,
  data,
  ownStaffId = null,
  offline = false,
}: {
  children: ReactNode;
  data?: Schedule;
  ownStaffId?: number | null;
  offline?: boolean;
}) {
  const [people, setPeople] = useState<Person[]>([]);
  const [shared, setShared] = useState<Schedule>();
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const schedule = data ?? shared;

  function open({ id, name }: Person, sessionId?: number) {
    setPeople((previous) => {
      const index = previous.findIndex((person) => person.id === id);
      return index < 0
        ? [...previous, { id, name, sessionId }]
        : previous.slice(0, index + 1);
    });
    if (schedule || pending.current) return;
    pending.current = true;
    setFailed(false);
    void api<Schedule>("/api/workspace?view=members")
      .then(setShared, () => setFailed(true))
      .finally(() => {
        pending.current = false;
      });
  }
  const close = () => setPeople((previous) => previous.slice(0, -1));

  return (
    <MemberPreviewContext.Provider value={open}>
      {children}
      {people.map((person) => {
        const member = schedule?.staffs.find((staff) => staff.id === person.id);
        return (
          <MemberDialog
            key={person.id}
            title={person.name || "メンバー詳細"}
            close={close}
          >
            {member ? (
              <MemberProfileBody
                member={member}
                ownStaffId={ownStaffId}
                data={schedule}
                variant="dialog"
                fromSessionId={person.sessionId}
                offline={offline}
                onClose={close}
              />
            ) : (
              <>
                <button type="button" className="light" onClick={close}>
                  閉じる
                </button>
                <p role="status">
                  {failed
                    ? "プロフィールを読み込めませんでした。"
                    : schedule
                      ? "このメンバーは見つかりませんでした。"
                      : "プロフィールを読み込み中…"}
                </p>
                {failed && (
                  <button
                    type="button"
                    className="light"
                    onClick={() => open(person, person.sessionId)}
                  >
                    再読み込み
                  </button>
                )}
                {!offline && (
                  <a href={`/members/${person.id}`}>プロフィール詳細を見る</a>
                )}
              </>
            )}
          </MemberDialog>
        );
      })}
    </MemberPreviewContext.Provider>
  );
}
