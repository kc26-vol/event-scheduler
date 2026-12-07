import { z } from "zod";
import { check, HttpError, snapshot, write, type Bindings } from "./db";
import { adminSession, readForAdmin } from "./admin-session";
import { reviewDays } from "./review-timetable";
import { activityTimestamp, eventDateTime } from "./event-time";
import { appOrigin } from "./app-origin";
import {
  changePlan,
  currentFields,
  operation,
  type ChangeGroup,
} from "./change-plan";

export const proposalInput = z.strictObject({
  request_id: z
    .uuid()
    .describe("Unique request UUID. Reuse only for retrying the same save."),
  title: z.string().trim().min(1).max(180),
  operations: z.array(operation).min(1).max(80),
  change_set_id: z
    .uuid()
    .optional()
    .describe(
      "Existing proposal to revise. Provide its expected_revision and the complete replacement operation list.",
    ),
  expected_revision: z.int().positive().optional(),
});
export type StageInput = z.infer<typeof proposalInput>;
export const proposalOutput = z.object({
  change_set_id: z.uuid(),
  revision: z.int().positive(),
  status: z.enum(["pending_review", "superseded", "applied", "rejected"]),
  summary: z.string(),
  review_url: z.url(),
});
type Revision = {
  id: string;
  author: number;
  revision: number;
  latest: number;
  title: string;
  created_at: string;
  operations: string;
  planned_assignments: string;
  review: string;
  applied_at: string | null;
  applied_by: number | null;
  author_name: string;
  applier_name: string | null;
  rejected_at: string | null;
  rejecter_name: string | null;
};
const selection = `SELECT c.id,c.author,c.revision latest,c.applied_at,c.applied_by,c.rejected_at,r.revision,r.title,r.review,r.operations,r.planned_assignments,r.created_at,
  a.email author_name,b.email applier_name,d.email rejecter_name FROM change_sets c JOIN change_set_revisions r ON r.proposal=c.id
  JOIN login_accounts a ON a.id=c.author LEFT JOIN login_accounts b ON b.id=c.applied_by LEFT JOIN login_accounts d ON d.id=c.rejected_by`;
function recordQuery(db: D1Database, id: string, revision?: number) {
  return db
    .prepare(
      selection +
        " WHERE c.id=? AND r.revision=" +
        (revision === undefined ? "c.revision" : "?"),
    )
    .bind(id, ...(revision === undefined ? [] : [revision]));
}
function summary(env: Bindings, r: Revision) {
  return {
    change_set_id: r.id,
    revision: r.revision,
    status:
      r.revision !== r.latest
        ? ("superseded" as const)
        : r.applied_at
          ? ("applied" as const)
          : r.rejected_at
            ? ("rejected" as const)
            : ("pending_review" as const),
    summary: r.title,
    review_url: appOrigin(env) + reviewPath(r.id, r.revision),
  };
}
export function reviewPath(id: string, revision: number) {
  return "/admin/change-sets/" + id + "/revisions/" + revision;
}
export async function readProposal(
  env: Bindings,
  id: string,
  revision?: number,
) {
  const r = await recordQuery(env.DB, id, revision).first<Revision>();
  check(r, "変更案が見つかりません", 404);
  return { ...summary(env, r), groups: JSON.parse(r.review) as ChangeGroup[] };
}
export async function stageProposal(
  env: Bindings,
  actor: number,
  input: StageInput,
) {
  const db = env.DB,
    { title, operations, request_id, expected_revision } = input;
  check(
    (input.change_set_id === undefined) === (expected_revision === undefined),
    "変更案IDと編集元の版を指定してください",
  );
  const id = input.change_set_id ?? crypto.randomUUID(),
    revision = (expected_revision ?? 0) + 1;
  const encoded = JSON.stringify(operations);
  async function prior() {
    const r = await db
      .prepare(selection + " WHERE r.request_id=?")
      .bind(request_id)
      .first<Revision>();
    if (!r) return;
    check(
      r.author === actor &&
        r.revision === revision &&
        r.title === title &&
        r.operations === encoded &&
        (!input.change_set_id || id === r.id),
      "保存リクエストのIDが使用済みです",
      409,
    );
    return summary(env, r);
  }
  const previous = await prior();
  if (previous) return previous;
  const state = await snapshot(db),
    { review, planned } = changePlan(db, state, operations);
  const active =
    "EXISTS (SELECT 1 FROM login_accounts WHERE id=? AND active=1 AND role='admin')";
  try {
    const result = await db.batch([
      expected_revision === undefined
        ? db
            .prepare(
              `INSERT INTO change_sets(id,author,revision) SELECT ?,?,1 WHERE ${active}`,
            )
            .bind(id, actor, actor)
        : db
            .prepare(
              `UPDATE change_sets SET revision=revision+1 WHERE id=? AND revision=? AND author=? AND applied_at IS NULL AND rejected_at IS NULL AND ${active}`,
            )
            .bind(id, expected_revision, actor, actor),
      db
        .prepare(
          "INSERT INTO change_set_revisions(proposal,revision,request_id,title,operations,review,planned_assignments) SELECT ?,?,?,?,?,?,? WHERE changes()=1",
        )
        .bind(
          id,
          revision,
          request_id,
          title,
          encoded,
          JSON.stringify(review),
          JSON.stringify(planned),
        ),
    ]);
    check(
      result[1].meta.changes === 1,
      "変更案の最新版と編集権限を確認してください",
      409,
    );
  } catch (e) {
    const saved = await prior();
    if (saved) return saved;
    throw e;
  }
  return readProposal(env, id, revision);
}
export async function adminProposalList(
  db: D1Database,
  actor: number,
  session: string,
) {
  const [list] = await readForAdmin(db, actor, session, [
    db.prepare(
      `SELECT c.id,c.revision,r.title,c.applied_at,c.rejected_at,r.created_at FROM change_sets c JOIN change_set_revisions r ON r.proposal=c.id AND r.revision=c.revision ORDER BY (c.applied_at IS NOT NULL OR c.rejected_at IS NOT NULL),r.created_at DESC,c.rowid DESC`,
    ),
  ]);
  return list.results as {
    id: string;
    revision: number;
    title: string;
    applied_at: string | null;
    rejected_at: string | null;
    created_at: string;
  }[];
}
export async function inspectProposal(
  env: Bindings,
  actor: number,
  session: string,
  id: string,
  revision: number,
) {
  const [result] = await readForAdmin(env.DB, actor, session, [
    recordQuery(env.DB, id, revision),
  ]);
  const r = result.results[0] as Revision | undefined;
  check(r, "変更案が見つかりません", 404);
  const base = {
    ...summary(env, r),
    latest: r.latest,
    author: r.author_name,
    created: r.created_at,
    applier: r.applier_name,
    applied: r.applied_at,
    rejecter: r.rejecter_name,
    rejected: r.rejected_at,
    groups: JSON.parse(r.review) as ChangeGroup[],
  };
  return { r, base };
}
function preview(
  env: Bindings,
  r: Revision,
  state: Awaited<ReturnType<typeof snapshot>>,
) {
  const plan = changePlan(
    env.DB,
    state,
    JSON.parse(r.operations),
    JSON.parse(r.planned_assignments),
  );
  // Older revisions recorded the field diff and impact, without slot snapshots.
  const stored = JSON.parse(r.review) as ChangeGroup[];
  const withSlots = new Set(stored.filter((g) => g.slot).map((g) => g.key));
  const comparable = plan.review.map((group) => {
    if (withSlots.has(group.key)) return group;
    const { slot, ...originalFields } = group;
    return originalFields;
  });
  return {
    ...plan,
    version: state.version,
    changed: JSON.stringify(comparable) !== r.review,
  };
}
export async function reviewProposal(
  env: Bindings,
  actor: number,
  session: string,
  id: string,
  revision: number,
) {
  const { r, base } = await inspectProposal(env, actor, session, id, revision);
  let conflict = "",
    current: ChangeGroup[] = [];
  let timetableDays: string[] = [];
  const surrounding: {
    key: string;
    title: string;
    room: string | null;
    start: string;
    end: string;
  }[] = [];
  if (base.status === "pending_review") {
    const state = await snapshot(env.DB);
    try {
      const plan = preview(env, r, state);
      if (plan.changed) {
        conflict =
          "提案時から対象データが変わりました。接続元のチャットで変更案を更新してください。";
      }
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      conflict = e.message;
    }
    if (conflict) current = currentFields(state.rows, base.groups);
    else {
      // Historical revisions only contain their own frozen changes. Surround
      // pending proposals with untouched sessions from the same preview snapshot.
      timetableDays = reviewDays(
        base.groups,
        state.rows.event_days.map((d) => String(d.date)),
      );
      const days = timetableDays.map((day) =>
        activityTimestamp(day + "T00:00"),
      );
      const affected = new Set(base.groups.map((g) => g.key));
      const rooms = new Map(
        state.rows.rooms.map((r) => [r.id, r.name + " (#" + r.id + ")"]),
      );
      for (const session of state.rows.sessions) {
        const key = "sessions/" + session.id;
        const start = eventDateTime(String(session.start_time));
        const end = eventDateTime(String(session.end_time));
        const from = activityTimestamp(start),
          to = activityTimestamp(end);
        if (
          affected.has(key) ||
          !days.some(
            (midnight) => from < midnight + 86_400_000 && to > midnight,
          )
        )
          continue;
        surrounding.push({
          key,
          title: String(session.title),
          room: rooms.get(session.room_id) ?? null,
          start,
          end,
        });
      }
    }
  }
  return { ...base, conflict, current, surrounding, timetableDays };
}
export async function applyProposal(
  env: Bindings,
  actor: number,
  session: string,
  id: string,
  revision: number,
) {
  const { r, base } = await inspectProposal(env, actor, session, id, revision);
  check(
    r.latest === revision,
    "新しい版があります。最新版を確認してください",
    409,
  );
  check(!r.rejected_at, "この変更案は棄却済みです", 409);
  if (r.applied_at) return base;
  const plan = preview(env, r, await snapshot(env.DB));
  check(
    !plan.changed,
    "対象データが変わりました。最新の差分を確認してください",
    409,
  );
  const db = env.DB;
  try {
    await write(db, plan.version, [
      db
        .prepare(
          `UPDATE change_sets SET applied_at=CURRENT_TIMESTAMP,applied_by=?
      WHERE id=? AND revision=? AND applied_at IS NULL AND rejected_at IS NULL AND ${adminSession}`,
        )
        .bind(actor, id, revision, session, actor),
      db.prepare(
        "UPDATE scheduler_revision SET version=-1 WHERE id=1 AND changes()<>1",
      ),
      ...plan.statements,
    ]);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 409) throw error;
    const again = await inspectProposal(env, actor, session, id, revision);
    if (!again.r.applied_at || again.r.latest !== revision) throw error;
  }
  return readProposal(env, id, revision);
}

export async function rejectProposal(
  env: Bindings,
  actor: number,
  session: string,
  id: string,
  revision: number,
) {
  // A single guarded update competes with Apply and revision saves. No schedule writes are needed.
  await env.DB.prepare(
    `UPDATE change_sets SET rejected_at=CURRENT_TIMESTAMP,rejected_by=?
    WHERE id=? AND revision=? AND applied_at IS NULL AND rejected_at IS NULL AND ${adminSession}`,
  )
    .bind(actor, id, revision, session, actor)
    .run();
  const { base } = await inspectProposal(env, actor, session, id, revision);
  check(
    base.latest === revision,
    "新しい版があります。最新版を確認してください",
    409,
  );
  check(base.status === "rejected", "適用済みの変更案は棄却できません", 409);
  return base;
}
