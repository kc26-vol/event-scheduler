import { cookie, digest, emailAddress, type Account } from "./accounts";
import { appOrigin } from "./app-origin";
import { check, HttpError, type Bindings } from "./db";
import { mailAudienceSql } from "./mail-audience";
import { retryFailedNoticeRecipients } from "./notice-dispatch";

export type MailKind = "announcement" | "reminder";
export type MailScope = "roster" | "manual" | "combined";
export type MailDeliveryStatus =
  "queued" | "claimed" | "provider_accepted" | "failed" | "skipped" | "unknown";
export type MailExclusion =
  | "opted_out"
  | "admin_stopped"
  | "inactive"
  | "removed"
  | "completed"
  | "excluded_by_sender"
  | "staging_recipient";
export type MailTemplate = {
  kind: MailKind;
  subject: string;
  text: string;
  version: number;
};
export type MailRecipient = {
  accountId: number | null;
  staffId: number | null;
  name: string;
  email: string;
  source: "roster" | "manual";
  eligible: boolean;
  reason: MailExclusion | null;
};
export type MailPreview = {
  template: MailTemplate;
  deliveryText: string;
  myPageLink: string;
  myPageLinkStart: number;
  token: string;
  people: number;
  rosterPeople: number;
  manualAddresses: number;
  addresses: number;
  skipped: number;
  recipients: MailRecipient[];
};
export type MailCampaignSummary = {
  id: string;
  kind: MailKind;
  scope: MailScope;
  subject: string;
  confirmedAt: number;
  total: number;
  counts: Record<MailDeliveryStatus, number>;
};
export type MailDelivery = {
  id: number;
  accountId: number | null;
  name: string;
  email: string;
  source: "roster" | "manual";
  status: MailDeliveryStatus;
  reason: string | null;
  updatedAt: number;
  providerMessageId: string | null;
  attempts: number;
  events: MailDeliveryEvent[];
};
export type MailDeliveryEvent = {
  attempt: number;
  status: MailDeliveryStatus;
  reason: string | null;
  recordedAt: number;
};
export type MailCampaignDetail = MailCampaignSummary & {
  text: string;
  recipients: MailDelivery[];
};

type Audience = {
  scope: MailScope;
  emails: string[];
  excludedEmails: string[];
};
type Input = Record<string, unknown>;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const statuses: MailDeliveryStatus[] = [
  "queued",
  "claimed",
  "provider_accepted",
  "failed",
  "skipped",
  "unknown",
];
const adminSession = `EXISTS(SELECT 1 FROM login_sessions s JOIN login_accounts actor ON actor.id=s.account_id
  WHERE s.token_hash=? AND s.expires_at>unixepoch() AND s.shift_preview IS NULL AND actor.id=? AND actor.active=1 AND actor.role='admin')`;
const audienceJson = (
  env: Bindings,
) => `WITH candidates AS (${mailAudienceSql(env)}), excluded AS (SELECT value AS email FROM json_each(?))
  SELECT json_group_array(json_array(accountId,staffId,name,email,source,
    coalesce(reason, CASE WHEN email IN (SELECT email FROM excluded) THEN 'excluded_by_sender' END)
  ) ORDER BY email) AS snapshot FROM candidates`;
const templateSql =
  "SELECT kind,subject,text,version FROM notice_templates WHERE kind=?";

// The same login session can enter preview in another tab after currentAccount was read.
async function readForAdmin(
  db: D1Database,
  actorId: number,
  session: string,
  statements: D1PreparedStatement[],
) {
  const [authorization, ...results] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT 1 WHERE ${adminSession}`).bind(session, actorId),
    ...statements,
  ]);
  check(authorization.results.length, "管理者権限が必要です", 403);
  return results;
}
function kindOf(value: unknown): MailKind {
  check(
    value === "announcement" || value === "reminder",
    "メールの種類を確認してください",
  );
  return value;
}
function normalizedEmails(values: unknown): string[] {
  check(Array.isArray(values), "送信先を確認してください");
  return [
    ...new Set(
      values.map((value) => {
        check(
          typeof value === "string" && !/[;,\x00-\x1f\x7f]/.test(value),
          "1件ずつ有効なメールアドレスを入力してください",
        );
        return emailAddress(value);
      }),
    ),
  ].sort();
}
function audienceOf(input: Input): Audience {
  const scope = input.scope ?? "roster";
  check(
    scope === "roster" || scope === "manual" || scope === "combined",
    "送信対象を確認してください",
  );
  const emails = normalizedEmails(input.emails ?? []);
  const excludedEmails = normalizedEmails(
    input.excludedEmails === undefined ? [] : input.excludedEmails,
  );
  check(
    scope !== "roster" || !emails.length,
    "手入力した宛先の送信方法を確認してください",
  );
  check(scope !== "manual" || emails.length, "手入力の宛先を追加してください");
  return { scope, emails, excludedEmails };
}

// Preserve existing campaign receipt fingerprints when no addresses are excluded.
function audienceKey({ scope, emails, excludedEmails }: Audience) {
  return excludedEmails.length
    ? [scope, emails, excludedEmails]
    : [scope, emails];
}
async function inputOf(req: Request): Promise<Input> {
  check(
    req.headers.get("content-type")?.split(";")[0].trim() ===
      "application/json",
    "JSON が必要です",
    415,
  );
  const input: unknown = await req.json().catch(() => null);
  check(
    input && typeof input === "object" && !Array.isArray(input),
    "入力が正しくありません",
  );
  return input as Input;
}
function templateContent(input: Input) {
  const { subject, text } = input;
  check(
    typeof subject === "string" &&
      subject.length <= 180 &&
      !/[\r\n]/.test(subject),
    "件名は180文字以内の1行で入力してください",
  );
  check(
    typeof text === "string" && text.length <= 16000,
    "本文は16,000文字以内で入力してください",
  );
  return { subject: subject.trim(), text: text.trim() };
}
function textWithMyPage(text: string, base: string) {
  const target = new URL("/#shift-preference-summary", base);
  const instruction =
    "以下のリンクからマイページを開き、セッション希望を登録・更新してください。";
  // An administrator may have saved the previous link instruction in a custom draft.
  const hasInstruction =
    text.includes(instruction) ||
    text.includes("以下のリンクからマイページを開き、シフト希望を登録・更新してください。");
  for (const match of text.matchAll(
    /https?:\/\/[^\s<>()"'「」『』【】（）［］、。]+/gi,
  )) {
    const link = match[0].replace(/[.,;!?]+$/, "");
    const url = URL.parse(link);
    if (
      url?.origin === target.origin &&
      url.pathname === target.pathname &&
      !url.username &&
      !url.password &&
      !url.search &&
      (!url.hash || url.hash === target.hash)
    ) {
      const prefix = hasInstruction ? "" : instruction + "\n\n";
      return {
        deliveryText: prefix + text,
        myPageLink: link,
        myPageLinkStart: prefix.length + match.index,
      };
    }
  }
  const prefix = text ? text + "\n\n" : "";
  const deliveryText =
    prefix + (hasInstruction ? "" : instruction + "\n") + target.href;
  return {
    deliveryText,
    myPageLink: target.href,
    myPageLinkStart: deliveryText.length - target.href.length,
  };
}

async function preview(
  env: Bindings,
  actorId: number,
  session: string,
  kind: MailKind,
  audience: Audience,
) {
  const args = [
    audience.scope,
    JSON.stringify(audience.emails),
    kind,
    JSON.stringify(audience.excludedEmails),
  ] as const;
  const db = env.DB;
  const [templates, rec] = await readForAdmin(db, actorId, session, [
    db.prepare(templateSql).bind(kind),
    db.prepare(audienceJson(env)).bind(...args),
  ]);
  const template = templates.results[0] as MailTemplate | undefined;
  check(template, "テンプレートがありません", 404);
  const snapshot = String(rec.results[0].snapshot);
  type Tuple = [
    number | null,
    number | null,
    string,
    string,
    MailRecipient["source"],
    MailExclusion | null,
  ];
  const rows: Tuple[] = JSON.parse(snapshot);
  const recipients = rows.map(
    ([accountId, staffId, name, email, source, reason]) => ({
      accountId,
      staffId,
      name,
      email,
      source,
      reason,
      eligible: reason === null,
    }),
  );
  const eligible = recipients.filter((r) => r.eligible);
  const people = new Set(
    eligible.flatMap((r) => (r.accountId === null ? [] : [r.accountId])),
  ).size;
  const rosterPeople = new Set(
    eligible.flatMap((r) => (r.staffId === null ? [] : [r.staffId])),
  ).size;
  const delivery = textWithMyPage(template.text, appOrigin(env));
  const value: MailPreview = {
    template,
    ...delivery,
    token: digest(
      JSON.stringify([
        actorId,
        template,
        delivery.deliveryText,
        ...audienceKey(audience),
        snapshot,
      ]),
    ),
    people,
    rosterPeople,
    manualAddresses: eligible.filter((r) => r.source === "manual").length,
    addresses: eligible.length,
    skipped: recipients.length - eligible.length,
    recipients,
  };
  return { value, snapshot, args };
}
const countsSql = statuses
  .map((s) => `count(CASE WHEN r.status='${s}' THEN 1 END) AS ${s}`)
  .join(",");
type SummaryRow = Omit<MailCampaignSummary, "counts"> &
  Record<MailDeliveryStatus, number>;
function summaryQuery(db: D1Database, id?: string) {
  const statement =
    db.prepare(`SELECT c.id,c.kind,c.scope,c.subject,c.confirmed_at AS confirmedAt,
    count(r.id) AS total,${countsSql} FROM notice_campaigns c LEFT JOIN notice_recipients r ON r.campaign_id=c.id
    ${id ? "WHERE c.id=?" : ""} GROUP BY c.id ORDER BY c.confirmed_at DESC,c.rowid DESC`);
  return id ? statement.bind(id) : statement;
}
function summaryOf(row: SummaryRow): MailCampaignSummary {
  return {
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    subject: row.subject,
    confirmedAt: row.confirmedAt,
    total: row.total,
    counts: Object.fromEntries(statuses.map((s) => [s, row[s]])) as Record<
      MailDeliveryStatus,
      number
    >,
  };
}
async function confirm(
  env: Bindings,
  actor: Account,
  session: string,
  input: Input,
) {
  const kind = kindOf(input.kind),
    audience = audienceOf(input);
  check(input.confirmed === true, "送信前に宛先と本文を確認してください");
  check(
    typeof input.requestId === "string" && uuid.test(input.requestId),
    "送信確認を開き直してください",
  );
  check(
    typeof input.token === "string" && /^[0-9a-f]{64}$/.test(input.token),
    "宛先を再確認してください",
  );
  const id = input.requestId.toLowerCase();
  const fingerprint = digest(
    JSON.stringify([input.token, kind, ...audienceKey(audience)]),
  );
  const receiptSql =
    "SELECT actor_id,preview_hash FROM notice_campaigns WHERE id=?";
  const receipt = (r: Record<string, unknown>) => {
    check(
      r.actor_id === actor.id && r.preview_hash === fingerprint,
      "別の送信内容で使用された確認番号です",
      409,
    );
    return Response.json({ id });
  };
  const [receipts] = await readForAdmin(env.DB, actor.id, session, [
    env.DB.prepare(receiptSql).bind(id),
  ]);
  if (receipts.results[0]) return receipt(receipts.results[0]);
  const { value, snapshot, args } = await preview(
    env,
    actor.id,
    session,
    kind,
    audience,
  );
  check(
    value.token === input.token,
    "テンプレートまたは宛先が変更されました。送信内容を再確認してください。",
    409,
  );
  check(
    value.template.subject && value.template.text,
    "件名と本文を保存してください",
    409,
  );
  check(value.addresses, "送信可能な宛先がありません", 409);
  check(
    env.MAILER && env.AUTH_EMAIL_FROM,
    "メール送信が設定されていません",
    503,
  );
  // Compare the entire reviewed directory in the same D1 transaction as the snapshot.
  // Conflicting retries can't attach recipients to a different actor's campaign.
  const [authorized, , , result] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT 1 WHERE ${adminSession}`).bind(session, actor.id),
    env.DB.prepare(
      `INSERT INTO notice_campaigns(id,kind,scope,subject,text,actor_id,preview_hash)
      SELECT ?,t.kind,?,t.subject,?,?,? FROM notice_templates t WHERE t.kind=? AND t.version=? AND t.subject=? AND t.text=?
      AND ${adminSession} AND (${audienceJson(env)})=?
      ON CONFLICT(id) DO NOTHING`,
    ).bind(
      id,
      audience.scope,
      value.deliveryText,
      actor.id,
      fingerprint,
      kind,
      value.template.version,
      value.template.subject,
      value.template.text,
      session,
      actor.id,
      ...args,
      snapshot,
    ),
    env.DB.prepare(
      `INSERT INTO notice_recipients(campaign_id,account_id,staff_id,staff_name,email,source,status,reason)
      SELECT c.id,row.value->>0,row.value->>1,row.value->>2,row.value->>3,row.value->>4,
        CASE WHEN row.value->>5 IS NULL THEN 'queued' ELSE 'skipped' END,coalesce(row.value->>5,'')
      FROM notice_campaigns c, json_each(?) row WHERE c.id=? AND c.actor_id=? AND c.preview_hash=? AND ${adminSession}
      ON CONFLICT(campaign_id,email) DO NOTHING`,
    ).bind(snapshot, id, actor.id, fingerprint, session, actor.id),
    env.DB.prepare(receiptSql).bind(id),
  ]);
  check(authorized.results.length, "管理者権限が必要です", 403);
  check(
    result.results[0],
    "テンプレートまたは宛先が変更されました。送信内容を再確認してください。",
    409,
  );
  return receipt(result.results[0]);
}
export async function mailCampaignRoute(
  req: Request,
  env: Bindings,
  actor: Account,
  parts: string[],
): Promise<Response> {
  check(actor.role === "admin", "管理者権限が必要です", 403);
  const db = env.DB,
    session = digest(cookie(req, "es_session"));
  const [page, arg] = parts;
  const read = (...queries: D1PreparedStatement[]) =>
    readForAdmin(db, actor.id, session, queries);
  if (parts.length === 2 && page === "templates") {
    const kind = kindOf(arg);
    if (req.method === "GET") {
      const [templates] = await read(db.prepare(templateSql).bind(kind));
      const template = templates.results[0];
      check(template, "テンプレートがありません", 404);
      return Response.json(template);
    }
    check(req.method === "PUT", "Method not allowed", 405);
    const input = await inputOf(req);
    check(
      typeof input.version === "number" &&
        Number.isSafeInteger(input.version) &&
        input.version > 0,
      "保存前に再読み込みしてください",
    );
    const { subject, text } = templateContent(input);
    const [authorized, updated] = await db.batch<Record<string, unknown>>([
      db.prepare(`SELECT 1 WHERE ${adminSession}`).bind(session, actor.id),
      db
        .prepare(
          `UPDATE notice_templates SET subject=?,text=?,version=version+1 WHERE kind=? AND version=?
        AND ${adminSession} RETURNING kind,subject,text,version`,
        )
        .bind(subject, text, kind, input.version, session, actor.id),
    ]);
    check(authorized.results.length, "管理者権限が必要です", 403);
    check(
      updated.results[0],
      "他の管理者がテンプレートを更新しました。再読み込みしてください。",
      409,
    );
    return Response.json(updated.results[0]);
  }
  if (parts.length === 2 && page === "preview") {
    check(
      req.method === "GET" || req.method === "POST",
      "Method not allowed",
      405,
    );
    const audience = audienceOf(req.method === "GET" ? {} : await inputOf(req));
    return Response.json(
      (await preview(env, actor.id, session, kindOf(arg), audience)).value,
    );
  }
  if (!parts.length) {
    if (req.method === "GET") {
      const [history] = await read(summaryQuery(db));
      return Response.json((history.results as SummaryRow[]).map(summaryOf));
    }
    check(req.method === "POST", "Method not allowed", 405);
    return confirm(env, actor, session, await inputOf(req));
  }
  check(uuid.test(page), "Not found", 404);
  if (parts.length === 2 && arg === "retry") {
    check(req.method === "POST", "Method not allowed", 405);
    const { confirmed, recipientId } = await inputOf(req);
    check(confirmed === true, "対象を確認してください");
    check(
      recipientId === undefined ||
        (typeof recipientId === "number" &&
          Number.isSafeInteger(recipientId) &&
          recipientId > 0),
      "宛先を確認してください",
    );
    const [campaigns] = await read(
      db.prepare("SELECT 1 FROM notice_campaigns WHERE id=?").bind(page),
    );
    check(campaigns.results.length, "Not found", 404);
    return Response.json({
      count: await retryFailedNoticeRecipients(
        db,
        page,
        actor.id,
        session,
        recipientId,
      ),
    });
  }
  if (parts.length === 1 && req.method === "GET") {
    // Read history counters, delivery statuses and previous attempts at one transaction boundary.
    const [summaries, body, rows, history] = await read(
      summaryQuery(db, page),
      db.prepare("SELECT text FROM notice_campaigns WHERE id=?").bind(page),
      db
        .prepare(
          `SELECT id,account_id AS accountId,staff_name AS name,email,source,status,nullif(reason,'') AS reason,updated_at AS updatedAt,attempts,
          provider_message_id AS providerMessageId
        FROM notice_recipients WHERE campaign_id=? ORDER BY email COLLATE NOCASE`,
        )
        .bind(page),
      db
        .prepare(
          `SELECT e.recipient_id AS recipientId, e.attempt,e.status,nullif(e.reason,'') AS reason,e.recorded_at AS recordedAt
        FROM notice_recipient_events e JOIN notice_recipients r ON r.id=e.recipient_id WHERE r.campaign_id=? ORDER BY e.id`,
        )
        .bind(page),
    );
    const summary = summaries.results[0] as SummaryRow | undefined;
    check(summary, "Not found", 404);
    const events = new Map<number, MailDeliveryEvent[]>();
    for (const row of history.results) {
      const { recipientId, ...event } = row as MailDeliveryEvent & {
        recipientId: number;
      };
      if (!events.has(recipientId)) events.set(recipientId, []);
      events.get(recipientId)!.push(event);
    }
    const recipients = rows.results.map((row) => ({
      ...row,
      events: events.get(Number(row.id)) ?? [],
    }));
    return Response.json({
      ...summaryOf(summary),
      text: body.results[0].text,
      recipients,
    });
  }
  throw new HttpError(404, "Not found");
}
