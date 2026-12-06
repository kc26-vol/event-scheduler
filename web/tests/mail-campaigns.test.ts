import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { digest } from "../lib/accounts";
import type { SchedulerMail } from "../lib/db";
import { dispatchNoticeCampaigns } from "../lib/notice-dispatch";
import { replaceStaffAvailability } from "../lib/staff-availability";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import { scheduler, request, loginFixture } from "./scheduler-fixture";
import type {
  MailCampaignDetail,
  MailCampaignSummary,
  MailPreview,
  MailTemplate,
} from "../lib/mail-campaigns";

async function setup(t: TestContext) {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "test@example.test",
  };
  await seedLocalAdmin(env.DB, "operator@example.test");
  const admin = await loginFixture(env.DB, "operator@example.test");
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO staffs(id,name,english_ok,english_level) VALUES(31,'Fixture One',0,'none'),(32,'Fixture Two',1,'business'),(33,'Fixture Three',1,NULL),(34,'Inactive',0,'none')",
    ),
    env.DB.prepare(
      "INSERT INTO login_accounts(id,email,role,active,staff_id) VALUES(31,'one@example.test','staff',1,31),(32,'two@example.test','staff',1,32),(33,'three@example.test','staff',1,33),(34,'inactive@example.test','staff',0,34)",
    ),
    env.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('one-alias@example.test',31),('former@example.test',31)",
    ),
    env.DB.prepare(
      "DELETE FROM login_account_emails WHERE email='former@example.test'",
    ),
    env.DB.prepare(
      "INSERT INTO rooms(id,name,capacity,floor) VALUES(22,'Test room',50,1)",
    ),
    env.DB
      .prepare(`INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,required_staff) VALUES
      (21,'Open','','22','2026-12-06T09:00','2026-12-06T10:00',0),
      (22,'All','','22','2026-12-07T09:00','2026-12-07T10:00',-1)`),
    env.DB.prepare("UPDATE sessions SET program_format='keynote' WHERE id=21"),
    env.DB.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(31),(32),(33)",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_days(staff_id,event_date,answer) SELECT sub.staff_id,d.date,'nonparticipating' FROM staff_availability_submissions sub CROSS JOIN event_days d",
    ),
    env.DB.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(31,'2026-12-06'),(32,'2026-12-06'),(33,'2026-12-06')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(32,22,1)",
    ),
  ]);
  const call = (
    path: string,
    method = "GET",
    data?: unknown,
    session = admin,
  ) => request(env, "/api/mail-campaigns" + path, method, data, session);
  const preview = async (
    kind = "announcement",
    scope = "roster",
    emails: string[] = [],
    excludedEmails?: string[],
  ) => {
    const r = await call("/preview/" + kind, "POST", {
      scope,
      emails,
      excludedEmails,
    });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json() as Promise<MailPreview>;
  };
  return { env, admin, call, preview, send };
}

test("only real administrators edit separate versioned templates or review mail addresses", async (t) => {
  const { env, admin, call, send } = await setup(t);
  const staff = await loginFixture(env.DB, "one@example.test");
  for (const [path, method, body] of [
    ["", "GET", undefined],
    ["/preview/announcement", "POST", {}],
    ["/templates/reminder", "PUT", { subject: "x", text: "y", version: 1 }],
    ["", "POST", {}],
  ] as const)
    assert.equal((await call(path, method, body, staff)).status, 403);
  assert.equal(
    (await call("/preview/announcement", "GET", undefined, "")).status,
    401,
  );
  const otherSession = await loginFixture(env.DB, "operator@example.test");
  const previewMode = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    otherSession,
  );
  const marker = previewMode.headers
    .getSetCookie()
    .map((h) => h.split(";")[0])
    .join("; ");
  assert.equal(
    (
      await call(
        "/preview/announcement",
        "GET",
        undefined,
        otherSession + "; " + marker,
      )
    ).status,
    403,
  );
  // A tab with its old cookie has the same server session, now in preview.
  for (const [path, method, data] of [
    ["", "GET", undefined],
    ["/templates/announcement", "GET", undefined],
    ["/preview/announcement", "POST", {}],
    ["/templates/announcement", "PUT", { version: 1, subject: "x", text: "y" }],
  ] as const)
    assert.equal((await call(path, method, data, otherSession)).status, 403);
  const cross = await import("../lib/api").then(({ handle }) =>
    handle(
      new Request(
        "https://scheduler.test/api/mail-campaigns/templates/announcement",
        {
          method: "PUT",
          headers: {
            cookie: admin,
            origin: "https://other.test",
            "content-type": "application/json",
          },
          body: JSON.stringify({ version: 1, subject: "x", text: "y" }),
        },
      ),
      env,
      ["api", "mail-campaigns", "templates", "announcement"],
    ),
  );
  assert.equal(cross.status, 403);
  const reminder = (await (
    await call("/templates/reminder")
  ).json()) as MailTemplate;
  const template = (await (
    await call("/templates/announcement")
  ).json()) as MailTemplate;
  const changes = {
    version: template.version,
    subject: "Fixture announcement",
    text: "Fixture body",
  };
  assert.equal(
    (await call("/templates/announcement", "PUT", changes)).status,
    200,
  );
  assert.equal(
    (await call("/templates/announcement", "PUT", changes)).status,
    409,
  );
  assert.deepEqual(await (await call("/templates/reminder")).json(), reminder);
  assert.equal(
    (
      await call("/templates/announcement", "PUT", {
        ...changes,
        version: 2,
        subject: "unsafe\r\nheader",
      })
    ).status,
    400,
  );
  assert.deepEqual(await (await call("")).json(), []);
  assert.equal(send.mock.callCount(), 0);
});

test("roster, manual and reminder previews deduplicate aliases and honor opt outs, bans and completed shift days", async (t) => {
  const { env, preview, call, send } = await setup(t);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO notice_address_preferences(email,owner_stopped,admin_stopped,version) VALUES('one-alias@example.test',1,0,1),('blocked@example.test',0,1,1)",
    ),
  ]);
  const report = await preview();
  assert.equal(report.people, 3);
  assert.equal(report.addresses, 3);
  assert.equal(report.skipped, 1);
  const reminder = await preview("reminder", "combined", [
    "ONE@example.test",
    "external@example.test",
    "EXTERNAL@example.test",
    "blocked@example.test",
    "former@example.test",
    "inactive@example.test",
    "operator@example.test",
  ]);
  assert.equal(
    reminder.recipients.filter((r) => r.email === "external@example.test")
      .length,
    1,
  );
  const get = (email: string) =>
    reminder.recipients.find((r) => r.email === email + "@example.test")!;
  assert.equal(get("one").reason, "completed"); // No rankings, but day marked submitted.
  assert.equal(get("one-alias").reason, "opted_out");
  assert.equal(get("two").reason, "completed"); // A past choice on a logistics-only day does not create a TODO.
  assert.equal(get("three").reason, "completed"); // Staff may submit without any English level on file.
  assert.equal(get("blocked").reason, "admin_stopped");
  assert.equal(get("former").reason, "removed");
  assert.equal(get("inactive").reason, "inactive");
  assert.deepEqual(
    [get("operator").source, get("operator").eligible, get("operator").staffId],
    ["manual", true, null],
  );
  assert.deepEqual(
    [
      get("external").source,
      get("external").eligible,
      get("external").accountId,
    ],
    ["manual", true, null],
  );
  assert.equal(
    (await preview("announcement", "manual", ["external@example.test"]))
      .addresses,
    1,
  );
  assert.equal(
    (
      await call("/preview/announcement", "POST", {
        scope: "manual",
        emails: ["a@example.test,b@example.test"],
      })
    ).status,
    400,
  );
  assert.deepEqual(await (await call("")).json(), []);
  assert.equal(send.mock.callCount(), 0);
});

test("recipient edits affect only the reviewed campaign, retaining suppressions and separate aliases", async (t) => {
  const { env, preview, call, send } = await setup(t);
  const alias = "one-alias@example.test";
  const blocked = "two@example.test";
  const external = "outside@example.test";
  const unused = "unused@example.test";
  await env.DB.prepare(
    "INSERT INTO notice_address_preferences(email,owner_stopped,version) VALUES(?,1,1)",
  )
    .bind(blocked)
    .run();
  const scope = "combined";
  const emails = [external, alias];
  const excludedEmails = [alias, blocked, unused];
  const initial = await preview("announcement", scope, emails);
  const edited = await preview("announcement", scope, emails, excludedEmails);
  const normalized = await preview("announcement", scope, emails, [
    unused,
    blocked,
    alias.toUpperCase(),
    " " + alias + " ",
  ]);
  assert.deepEqual(normalized, edited);
  assert.equal(edited.addresses, 3);
  assert.equal(edited.skipped, 2);
  assert.equal(
    edited.recipients.find((r) => r.email === alias)?.reason,
    "excluded_by_sender",
  );
  assert.equal(
    edited.recipients.find((r) => r.email === blocked)?.reason,
    "opted_out",
  );
  assert.ok(!edited.recipients.some((r) => r.email === unused));
  const reminder = await preview("reminder", scope, emails, [alias]);
  assert.equal(
    reminder.recipients.find((r) => r.email === alias)?.reason,
    "completed",
  );
  assert.deepEqual(await preview("announcement", scope, emails, []), initial);

  const id = randomUUID();
  const payload = {
    kind: "announcement",
    scope,
    emails,
    excludedEmails,
    token: edited.token,
    requestId: id,
    confirmed: true,
  };
  assert.equal(
    (await call("", "POST", { ...payload, token: initial.token })).status,
    409,
  );
  assert.equal(
    (await call("", "POST", { ...payload, excludedEmails: [] })).status,
    409,
  );
  assert.equal((await call("", "POST", payload)).status, 200);
  assert.equal((await call("", "POST", payload)).status, 200);
  assert.equal(
    (await call("", "POST", { ...payload, excludedEmails: [alias, blocked] }))
      .status,
    409,
  );
  assert.equal(send.mock.callCount(), 0);
  await dispatchNoticeCampaigns(env);
  assert.deepEqual(
    send.mock.calls.map(({ arguments: [m] }) => "to" in m && m.to).sort(),
    ["one@example.test", external, "three@example.test"],
  );
  assert.ok(
    send.mock.calls.every(
      ({ arguments: [message] }) => message.text === edited.deliveryText,
    ),
  );
  const detail = (await (await call("/" + id)).json()) as MailCampaignDetail;
  assert.equal(detail.text, edited.deliveryText);
  assert.deepEqual(
    detail.recipients
      .filter((r) => r.status === "skipped")
      .map((r) => [r.email, r.reason, r.attempts]),
    [
      [alias, "excluded_by_sender", 0],
      [blocked, "opted_out", 0],
    ],
  );
  assert.deepEqual(await preview("announcement", scope, emails), initial);
});

test("reviewed mail includes the configured TODO link in both templates and preserves the administrator's draft", async (t) => {
  const { env, admin, preview, call } = await setup(t);
  const page = "https://scheduler.test/todos#shift-preference-summary";
  const instruction =
    "以下のリンクからTODO一覧を開き、セッション希望を登録・更新してください。";
  for (const kind of ["announcement", "reminder"]) {
    const reviewed = await preview(kind);
    assert.equal(
      reviewed.deliveryText,
      reviewed.template.text + "\n\n" + instruction + "\n" + page,
    );
    assert.equal(reviewed.myPageLink, page);
    assert.equal(reviewed.deliveryText.slice(reviewed.myPageLinkStart), page);
    const draft = (await (
      await call("/templates/" + kind)
    ).json()) as MailTemplate;
    assert.equal(draft.text, reviewed.template.text);
  }

  const setBody = async (text: string) => {
    const { template } = await preview();
    assert.equal(
      (
        await call("/templates/announcement", "PUT", {
          version: template.version,
          subject: template.subject,
          text,
        })
      ).status,
      200,
    );
    return preview();
  };
  const link = "https://SCHEDULER.test/todos";
  const custom =
    "詳しくは https://scheduler.test/sessions をご覧ください。TODO一覧は「" +
    link + "」です。";
  const withCustomLink = await setBody(custom);
  assert.equal(withCustomLink.deliveryText, instruction + "\n\n" + custom);
  assert.equal(withCustomLink.myPageLink, link);
  assert.equal(
    withCustomLink.myPageLinkStart,
    withCustomLink.deliveryText.indexOf(link),
  );
  const home = "予定は https://scheduler.test/ で確認できます。";
  const withHomeLink = await setBody(home);
  assert.equal(withHomeLink.deliveryText, home + "\n\n" + instruction + "\n" + page);
  assert.equal(withHomeLink.template.text, home);
  const complete = instruction + "\n" + page;
  assert.equal((await setBody(complete)).deliveryText, complete);
  assert.equal(
    (await setBody(instruction)).deliveryText,
    instruction + "\n\n" + page,
  );
  const previous = "以下のリンクからマイページを開き、シフト希望を登録・更新してください。";
  const savedBeforeRename = previous + "\nhttps://scheduler.test/#shift-preference-summary";
  const previousDraft = await setBody(savedBeforeRename);
  assert.equal(previousDraft.template.text, savedBeforeRename);
  assert.equal(previousDraft.deliveryText, savedBeforeRename + "\n\n" + page);
  assert.equal(previousDraft.myPageLink, page);
  const explicit = await setBody(custom);
  const payload = {
    kind: "announcement",
    requestId: randomUUID(),
    token: explicit.token,
    confirmed: true,
  };
  const alt = { ...env, APP_ORIGIN: "https://stg.scheduler.test" };
  const changed = await request(
    alt,
    "/api/mail-campaigns",
    "POST",
    payload,
    admin,
  );
  assert.equal(changed.status, 409);
  const otherOrigin: MailPreview = await (
    await request(
      alt,
      "/api/mail-campaigns/preview/announcement",
      "GET",
      undefined,
      admin,
    )
  ).json();
  assert.ok(
    otherOrigin.deliveryText.endsWith(
      "https://stg.scheduler.test/todos#shift-preference-summary",
    ),
  );
  assert.notEqual(otherOrigin.token, explicit.token);
  const unsafe = { ...env, APP_ORIGIN: "http://stg.scheduler.test" };
  assert.equal(
    (
      await request(
        unsafe,
        "/api/mail-campaigns/preview/announcement",
        "GET",
        undefined,
        admin,
      )
    ).status,
    503,
  );
});

test("an empty final recipient list cannot be confirmed, and malformed exclusions do not fall back to sending", async (t) => {
  const { call, preview, send } = await setup(t);
  const path = "/preview/announcement";
  for (const excludedEmails of [
    null,
    "one@example.test",
    ["broken"],
    ["a@example.test,b@example.test"],
  ]) {
    assert.equal((await call(path, "POST", { excludedEmails })).status, 400);
  }
  const emails = ["guest@example.test"];
  const audience = { scope: "manual", emails, excludedEmails: emails };
  const empty = await preview("announcement", audience.scope, emails, emails);
  assert.equal(empty.addresses, 0);
  assert.equal(
    (
      await call("", "POST", {
        ...audience,
        kind: "announcement",
        confirmed: true,
        token: empty.token,
        requestId: randomUUID(),
      })
    ).status,
    409,
  );
  assert.deepEqual(await (await call("")).json(), []);
  assert.equal(send.mock.callCount(), 0);
});

test("confirmation is explicit and atomic, rejects changed audiences and queues once for concurrent identical requests", async (t) => {
  const { env, admin, call, preview, send } = await setup(t);
  const scope = "combined",
    emails = ["outside@example.test", "ONE-ALIAS@EXAMPLE.TEST"];
  const p = await preview("announcement", scope, emails);
  const body = {
    kind: "announcement",
    scope,
    emails,
    token: p.token,
    confirmed: true,
    requestId: randomUUID(),
  };
  assert.equal(
    (await call("", "POST", { ...body, confirmed: false })).status,
    400,
  );
  const unconfigured = { ...env, MAILER: undefined };
  assert.equal(
    (await request(unconfigured, "/api/mail-campaigns", "POST", body, admin))
      .status,
    503,
  );
  await env.DB.prepare(
    "INSERT INTO notice_address_preferences(email,owner_stopped,admin_stopped,version) VALUES('one-alias@example.test',1,0,1)",
  ).run();
  assert.equal((await call("", "POST", body)).status, 409);
  const next = await preview("announcement", scope, emails);
  const edit = {
    version: next.template.version,
    subject: "Updated",
    text: "Reviewed text",
  };
  assert.equal(
    (await call("/templates/announcement", "PUT", edit)).status,
    200,
  );
  assert.equal(
    (await call("", "POST", { ...body, token: next.token })).status,
    409,
  );
  assert.deepEqual(await (await call("")).json(), []);
  const current = await preview("announcement", scope, emails);
  const approved = { ...body, token: current.token };
  const [one, two] = await Promise.all([
    call("", "POST", approved),
    call("", "POST", approved),
  ]);
  assert.equal(one.status, 200, await one.clone().text());
  assert.equal(two.status, 200, await two.clone().text());
  assert.equal(
    (
      await call("", "POST", {
        ...approved,
        emails: ["different@example.test"],
      })
    ).status,
    409,
  );
  const [history] = (await (await call("")).json()) as MailCampaignSummary[];
  assert.equal(history.id, body.requestId);
  assert.equal(history.total, 5);
  assert.equal(history.counts.queued, 4);
  assert.equal(history.counts.skipped, 1);
  const detail = (await (
    await call("/" + history.id)
  ).json()) as MailCampaignDetail;
  assert.equal(current.template.text, edit.text);
  assert.equal(detail.text, current.deliveryText);
  assert.equal(detail.recipients.length, 5);
  assert.equal(
    detail.recipients.find((r) => r.email === "one-alias@example.test")?.reason,
    "opted_out",
  );
  const receipt = await env.DB.prepare(
    "SELECT preview_hash FROM notice_campaigns WHERE id=?",
  )
    .bind(body.requestId)
    .first<string>("preview_hash");
  assert.equal(
    receipt,
    digest(
      JSON.stringify([
        current.token,
        body.kind,
        scope,
        emails.map((email) => email.toLowerCase()).sort(),
      ]),
    ),
  );
  // Even an already accepted request never creates another campaign or sends synchronously.
  await env.DB.prepare("UPDATE login_accounts SET active=0 WHERE id=31").run();
  assert.equal((await call("", "POST", approved)).status, 200);
  assert.equal(send.mock.callCount(), 0);
});

test("the confirmation transaction rejects an opt out or a switch to preview after the preliminary read", async (t) => {
  const { env, admin, preview, send } = await setup(t);
  for (const change of ["optout", "preview"]) {
    const reviewed = await preview();
    let changed = false;
    const raced = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            if (!changed && statements.length === 4) {
              changed = true;
              if (change === "optout")
                await env.DB.prepare(
                  "INSERT INTO notice_address_preferences(email,owner_stopped,version) VALUES('three@example.test',1,1)",
                ).run();
              else
                await request(
                  env,
                  "/auth/shift-preview",
                  "POST",
                  { role: "staff" },
                  admin,
                );
            }
            return target.batch(statements);
          };
        return Reflect.get(target, key);
      },
    });
    const response = await request(
      { ...env, DB: raced },
      "/api/mail-campaigns",
      "POST",
      {
        kind: "announcement",
        confirmed: true,
        requestId: randomUUID(),
        token: reviewed.token,
      },
      admin,
    );
    assert.equal(changed, true);
    assert.equal(response.status, change === "optout" ? 409 : 403);
    assert.equal(
      await env.DB.prepare("SELECT count(*) n FROM notice_campaigns").first(
        "n",
      ),
      0,
    );
    assert.equal(
      await env.DB.prepare("SELECT count(*) n FROM notice_recipients").first(
        "n",
      ),
      0,
    );
  }
  assert.equal(send.mock.callCount(), 0);
});

test("the admin receipt retains a failed attempt and the provider message ID after an explicit retry", async (t) => {
  const { env, call, preview } = await setup(t);
  const emails = ["receipt-fixture@example.test"],
    scope = "manual";
  const review = await preview("announcement", scope, emails),
    id = randomUUID();
  assert.equal(
    (
      await call("", "POST", {
        kind: "announcement",
        scope,
        emails,
        token: review.token,
        requestId: id,
        confirmed: true,
      })
    ).status,
    200,
  );
  const read = async () =>
    (await (await call("/" + id)).json()) as MailCampaignDetail;
  const initial = (await read()).recipients[0];
  assert.equal(initial.providerMessageId, null);
  // A temporarily unconfigured binding is a known failure before transport.
  await dispatchNoticeCampaigns({ ...env, MAILER: undefined });
  const failed = (await read()).recipients[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.providerMessageId, null);
  assert.equal(
    (
      await call("/" + id + "/retry", "POST", {
        confirmed: false,
        recipientId: failed.id,
      })
    ).status,
    400,
  );
  assert.deepEqual(
    await (
      await call("/" + id + "/retry", "POST", {
        confirmed: true,
        recipientId: failed.id,
      })
    ).json(),
    { count: 1 },
  );
  const delivery = t.mock.fn(async () => ({
    messageId: "fixture-mail-provider-id",
  }));
  await dispatchNoticeCampaigns({ ...env, MAILER: { send: delivery } });
  assert.equal(delivery.mock.callCount(), 1);
  const history = await read();
  const recipient = history.recipients[0];
  assert.equal(history.counts.provider_accepted, 1);
  assert.equal(recipient.providerMessageId, "fixture-mail-provider-id");
  assert.deepEqual(
    recipient.events.map((e) => e.status),
    ["claimed", "failed", "queued", "claimed", "provider_accepted"],
  );
});

test("reminders skip absent talk dates and reopen an attending date with a withdrawn choice", async (t) => {
  const { env, preview } = await setup(t);
  const reason = async () =>
    (await preview("reminder")).recipients.find(
      (r) => r.email === "two@example.test",
    )!.reason;
  assert.equal(await reason(), "completed");
  await env.DB.prepare(
    "INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,program_format) VALUES(24,'Panel','',22,'2026-12-07T12:00','2026-12-07T13:00','talk')",
  ).run();
  assert.equal(await reason(), "completed");
  const date = "2026-12-07";
  await env.DB.batch(
    replaceStaffAvailability(env.DB, 32, [
      { kind: "available", start_time: date + "T10:00", end_time: date + "T14:00" },
    ], date),
  );
  assert.equal(await reason(), null);
  await env.DB.prepare(
    "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(32,?)",
  ).bind(date).run();
  assert.equal(await reason(), null);
  await env.DB.prepare(
    "DELETE FROM staff_preferred_sessions WHERE staff_id=32 AND session_id=22",
  ).run();
  assert.equal(await reason(), "completed");
});

test("duplicate historical picks count a talk once in day completion and reminder eligibility", async (t) => {
  const { env, preview, send } = await setup(t);
  const date = "2026-12-06";
  const hours = (end: string) =>
    replaceStaffAvailability(
      env.DB,
      31,
      [
        {
          kind: "available",
          start_time: date + "T09:00",
          end_time: date + end,
        },
      ],
      date,
    );
  await env.DB.batch([
    ...hours("T10:00"),
    env.DB.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(31,?)",
    ).bind(date),
    env.DB.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(31,21,1),(31,21,2)",
    ),
  ]);
  const cookie = await loginFixture(env.DB, "one@example.test");
  async function check(covered: boolean) {
    const res = await request(
      env,
      "/api/shift-preferences",
      "GET",
      undefined,
      cookie,
    );
    assert.equal(res.status, 200);
    const saved = await res.json<ShiftPreferences>();
    assert.deepEqual(saved.sessionIds, covered ? [21] : []);
    assert.deepEqual(saved.completion.sessionDays, covered ? [date] : []);
    const reminder = await preview("reminder");
    const recipient = reminder.recipients.find(
      (r) => r.email === "one@example.test",
    )!;
    assert.equal(recipient.reason, covered ? "completed" : null);
    assert.equal(recipient.eligible, !covered);
  }
  await check(true);
  await env.DB.batch(hours("T09:30"));
  await check(false);
  await env.DB.batch(hours("T09:59:59.999"));
  await check(false);
  await env.DB.batch(hours("T10:00"));
  await check(true);
  assert.equal(send.mock.callCount(), 0);
});
