"use client";

import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Schedule } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { api } from "./client";
import { MemberDialog, MemberProfileBody } from "./MemberDirectory";

type Person = Pick<Staff, "id" | "name">;
const MemberPreviewContext = createContext<((person: Person) => void) | null>(
  null,
);
export const useMemberPreview = () => useContext(MemberPreviewContext);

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
  const [person, setPerson] = useState<Person | null>(null);
  const [shared, setShared] = useState<Schedule>();
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const schedule = data ?? shared;
  const member =
    person && schedule?.staffs.find((staff) => staff.id === person.id);

  function open({ id, name }: Person) {
    setPerson({ id, name });
    if (schedule || pending.current) return;
    pending.current = true;
    setFailed(false);
    void api<Schedule>("/api/workspace?view=members")
      .then(setShared, () => setFailed(true))
      .finally(() => {
        pending.current = false;
      });
  }
  const close = () => setPerson(null);

  return (
    <MemberPreviewContext.Provider value={open}>
      {children}
      {person && (
        <MemberDialog title={person.name || "メンバー詳細"} close={close}>
          {member ? (
            <MemberProfileBody
              member={member}
              ownStaffId={ownStaffId}
              data={schedule}
              variant="dialog"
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
                  onClick={() => open(person)}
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
      )}
    </MemberPreviewContext.Provider>
  );
}
