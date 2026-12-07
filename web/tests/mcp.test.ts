import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { handle } from "../lib/api";
import { digest } from "../lib/accounts";
import { reviewProposal } from "../lib/change-sets";
import { scheduler, loginFixture, origin, request } from "./scheduler-fixture";

test("ChatGPT OAuth, staging, immutable reviews and browser-only atomic Apply", async (t) => {
  const env = {
    ...(await scheduler(t)),
    MCP_CLIENT_SECRET: "fixture-secret",
    MCP_OPENWEBUI_CLIENT_SECRET: "fixture-openwebui",
  };
  const db = env.DB;
  await db.batch([
    db.prepare(
      "INSERT INTO login_accounts(email,role) VALUES('admin@example.test','admin'),('staff@example.test','staff')",
    ),
    db.prepare("INSERT INTO rooms(name,capacity) VALUES('受付',5)"),
    db.prepare(
      "INSERT INTO staffs(name,role) VALUES('山田','session'),('田中','session')",
    ),
    db.prepare(
      "INSERT INTO sessions(title,speaker,room_id,start_time,end_time,required_staff) VALUES('受付','',1,'2030-06-12T13:00','2030-06-12T14:00',2)",
    ),
    db.prepare("INSERT INTO assignments(session_id,staff_id) VALUES(1,1)"),
  ]);
  const admin = await loginFixture(db, "admin@example.test"),
    staff = await loginFixture(db, "staff@example.test");
  const call = (path: string, options: RequestInit = {}) =>
    handle(
      new Request(origin + path, options),
      env,
      path.split("?")[0].split("/").filter(Boolean),
    );
  async function rpc(method: string, params: unknown, access = "") {
    const response = await call("/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(access && { authorization: "Bearer " + access }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { response, body: (await response.json()) as any };
  }
  const invoke = (name: string, args: unknown, bearer: string) =>
    rpc("tools/call", { name, arguments: args }, bearer);
  assert.equal(
    (
      await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      })
    ).body.result.serverInfo.name,
    "event-scheduler",
  );
  const listing = (await rpc("tools/list", {})).body.result.tools;
  assert.ok(
    listing.some(
      (t: any) =>
        t.name === "stage_change_set" &&
        t.outputSchema.required.includes("review_url"),
    ),
  );
  const operationList = listing.find((t: any) => t.name === "stage_change_set")
    .inputSchema.properties.operations;
  assert.equal(operationList.maxItems, 80);
  const kinds = operationList.items.oneOf ?? operationList.items.anyOf;
  assert.equal(
    kinds.find((k: any) => k.properties.staff_ids).properties.staff_ids
      .maxItems,
    200,
  );
  assert.ok(listing.every((t: any) => !/apply|reject/.test(t.name)));
  assert.equal(
    (await invoke("get_event_catalog", {}, "")).response.status,
    401,
  );
  const resource = origin + "/mcp";
  assert.equal(
    (
      (await (
        await call("/.well-known/oauth-protected-resource/mcp")
      ).json()) as any
    ).resource,
    resource,
  );
  const metadata = (await (
    await call("/.well-known/oauth-authorization-server")
  ).json()) as any;
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect",
    verifier = "x".repeat(43);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "event-scheduler-chatgpt",
    redirect_uri: redirect,
    resource,
    state: "test-state",
    code_challenge_method: "S256",
    scope: "schedule:stage",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const auth = "/oauth/authorize?" + query;
  assert.equal((await call(auth)).status, 303);
  assert.equal((await call(auth, { headers: { cookie: staff } })).status, 403);
  assert.equal((await call(auth, { headers: { cookie: admin } })).status, 200);
  const consent = await call(auth, {
    method: "POST",
    headers: { cookie: admin, origin },
    body: new URLSearchParams(),
  });
  const callback = new URL(consent.headers.get("location")!);
  assert.equal(callback.searchParams.get("iss"), metadata.issuer);
  const tokens = (params: Record<string, string>) =>
    call("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: "event-scheduler-chatgpt",
        client_secret: "fixture-secret",
        resource,
        ...params,
      }),
    });
  const exchange = {
    grant_type: "authorization_code",
    code: callback.searchParams.get("code")!,
    redirect_uri: redirect,
    code_verifier: verifier,
  };
  assert.equal((await tokens({ ...exchange, code_verifier: "x" })).status, 400);
  const webId = "event-scheduler-openwebui",
    webRedirect =
      "https://chat.shion1305.com/oauth/clients/mcp:lfstaff-stg/callback";
  const webQuery = new URLSearchParams(query);
  webQuery.set("client_id", webId);
  assert.equal(
    (await call("/oauth/authorize?" + webQuery, { headers: { cookie: admin } }))
      .status,
    400,
  );
  const prodRedirect =
    "https://chat.shion1305.com/oauth/clients/mcp:lfstaff-prod/callback";
  for (const [connectionId, allowed, rejected] of [
    ["lfstaff-prod", prodRedirect, webRedirect],
    ["lfstaff-stg", webRedirect, prodRedirect],
  ] as const) {
    for (const redirectUri of [allowed, rejected]) {
      webQuery.set("redirect_uri", redirectUri);
      const response = await handle(
        new Request(origin + "/oauth/authorize?" + webQuery, {
          headers: { cookie: admin },
        }),
        { ...env, MCP_OPENWEBUI_CONNECTION_ID: connectionId },
        ["oauth", "authorize"],
      );
      assert.equal(response.status, redirectUri === allowed ? 200 : 400);
    }
  }
  webQuery.set("redirect_uri", webRedirect);
  const webAuth = "/oauth/authorize?" + webQuery;
  assert.equal(
    (await call(webAuth, { headers: { cookie: staff } })).status,
    403,
  );
  const consentPage = await call(webAuth, { headers: { cookie: admin } });
  assert.match(await consentPage.text(), /Open WebUI との接続/);
  const webConsent = await call(webAuth, {
    method: "POST",
    headers: { cookie: admin, origin },
    body: new URLSearchParams(),
  });
  const webCallback = new URL(webConsent.headers.get("location")!);
  assert.equal(webCallback.origin + webCallback.pathname, webRedirect);
  const webExchange = {
    ...exchange,
    code: webCallback.searchParams.get("code")!,
    redirect_uri: webRedirect,
  };
  const webCredentials = {
    client_id: webId,
    client_secret: "fixture-openwebui",
  };
  assert.equal((await tokens(webExchange)).status, 400);
  assert.equal(
    (await tokens({ ...webExchange, client_id: webId })).status,
    401,
  );
  const webIssued = await tokens({ ...webExchange, ...webCredentials });
  assert.equal(webIssued.status, 200);
  const webTokens = (await webIssued.json()) as {
    refresh_token: string;
    access_token: string;
  };
  const webProposal = (
    await invoke(
      "stage_change_set",
      {
        request_id: randomUUID(),
        title: "WebUI受付",
        operations: [
          { type: "create_room", name: "WebUI受付", floor: 1, capacity: 10 },
        ],
      },
      webTokens.access_token,
    )
  ).body.result;
  assert.ok(!webProposal.isError, JSON.stringify(webProposal));
  assert.equal(webProposal.structuredContent.status, "pending_review");
  assert.ok(
    webProposal.content[0].text.includes(
      webProposal.structuredContent.review_url,
    ),
  );
  assert.equal(
    await db
      .prepare("SELECT COUNT(*) FROM rooms WHERE name='WebUI受付'")
      .first("COUNT(*)"),
    0,
  );
  const refreshWeb = {
    grant_type: "refresh_token",
    refresh_token: webTokens.refresh_token,
  };
  assert.equal((await tokens(refreshWeb)).status, 400);
  assert.equal(
    (await tokens({ ...refreshWeb, ...webCredentials })).status,
    200,
  );
  const issued = (await (await tokens(exchange)).json()) as any;
  assert.equal((await tokens(exchange)).status, 400);
  const rotated = (await (
    await tokens({
      grant_type: "refresh_token",
      refresh_token: issued.refresh_token,
    })
  ).json()) as any;
  const access = rotated.access_token;
  assert.equal(
    (await invoke("get_event_catalog", {}, issued.access_token)).response
      .status,
    401,
  );
  const add = {
    request_id: randomUUID(),
    title: "午後受付の交代",
    operations: [
      {
        type: "reschedule_session",
        session_id: 1,
        start_time: "2030-06-12T13:30",
        end_time: "2030-06-12T14:30",
        room_id: 1,
      },
      { type: "remove_assignment", session_id: 1, staff_id: 1 },
      { type: "add_assignment", session_id: 1, staff_id: 2 },
    ],
  };
  const staged = (await invoke("stage_change_set", add, access)).body.result;
  assert.ok(!staged.isError, JSON.stringify(staged));
  const first = staged.structuredContent,
    id = first.change_set_id;
  assert.ok(staged.content[0].text.includes(first.review_url));
  assert.equal(first.status, "pending_review");
  assert.equal(
    (await invoke("stage_change_set", add, access)).body.result
      .structuredContent.change_set_id,
    id,
  );
  const assignee = () =>
    db.prepare("SELECT staff_id FROM assignments").first("staff_id");
  assert.equal(await assignee(), 1);
  for (const op of [
    { type: "set_event_day", date: "2030-06-12", meeting_place: "入口" },
    { type: "create_room", name: "別室", capacity: 20, floor: 2 },
    { type: "edit_room", room_id: 1, name: "受付A" },
    {
      type: "create_session",
      kind: "program",
      title: "発表",
      start_time: "2030-06-13T10:00",
      end_time: "2030-06-13T11:00",
      room_id: 1,
      required_staff: 0,
    },
    { type: "edit_session", session_id: 1, title: "受付当番" },
  ]) {
    const res = await invoke(
      "stage_change_set",
      { request_id: randomUUID(), title: op.type, operations: [op] },
      access,
    );
    assert.ok(!res.body.result.isError, JSON.stringify(res.body));
  }
  const revised = {
    ...add,
    request_id: randomUUID(),
    change_set_id: id,
    expected_revision: 1,
    operations: [
      ...add.operations,
      { type: "set_required_staff", session_id: 1, required_staff: 1 },
    ],
  };
  const second = (await invoke("stage_change_set", revised, access)).body.result
    .structuredContent;
  assert.equal(second.revision, 2);
  const apply = (v: number, identity = admin) =>
    request(
      env,
      "/api/change-sets/" + id + "/revisions/" + v + "/apply",
      "POST",
      {},
      identity,
    );
  assert.equal((await apply(1)).status, 409);
  assert.equal((await apply(2, staff)).status, 403);
  assert.equal((await apply(2, "")).status, 401);
  const details = () =>
    reviewProposal(env, 1, digest(admin.slice("es_session=".length)), id, 2);
  const reviewed = (await details()).groups;
  assert.equal(reviewed[0].shortage, false);
  assert.deepEqual(
    reviewed[0].slot?.before?.roster.map((p) => p.id),
    [1],
  );
  assert.deepEqual(
    reviewed[0].slot?.after.roster.map((p) => p.id),
    [2],
  );
  // Replay an already-staged revision saved before roster snapshots existed.
  const legacyReview = reviewed.map(({ slot, ...fields }) => fields);
  await db
    .prepare(
      "UPDATE change_set_revisions SET review=? WHERE proposal=? AND revision=2",
    )
    .bind(JSON.stringify(legacyReview), id)
    .run();
  assert.equal((await details()).conflict, "");
  await db.prepare("UPDATE sessions SET required_staff=4 WHERE id=1").run();
  assert.ok((await details()).conflict);
  assert.equal((await apply(2)).status, 409);
  assert.equal(await assignee(), 1);
  await db.prepare("UPDATE sessions SET required_staff=2 WHERE id=1").run();
  assert.equal((await apply(2)).status, 200);
  assert.equal(await assignee(), 2);
  assert.equal(
    await db
      .prepare("SELECT start_time FROM sessions WHERE id=1")
      .first("start_time"),
    "2030-06-12T13:30",
  );
  assert.equal((await apply(2)).status, 200);
  assert.equal(
    (await invoke("get_change_set", { change_set_id: id }, access)).body.result
      .structuredContent.status,
    "applied",
  );
  await db.prepare("UPDATE staffs SET role='general'").run();
  await db.prepare("UPDATE staffs SET english_ok=1 WHERE id=2").run();
  const named = (await invoke("list_staff", { query: "山田" }, access)).body
    .result.structuredContent.staff[0];
  const slotProposal = (
    await invoke(
      "stage_change_set",
      {
        title: "翌日の受付を2人配置",
        request_id: randomUUID(),
        operations: [
          {
            type: "create_session",
            kind: "volunteer",
            title: "新設受付",
            required_english_staff: 1,
            required_staff: 2,
            start_time: "2030-06-13T09:00",
            end_time: "2030-06-13T10:00",
            room_id: 1,
            staff_ids: [named.staff_id],
            auto_fill: true,
          },
        ],
      },
      access,
    )
  ).body.result;
  assert.ok(!slotProposal.isError, JSON.stringify(slotProposal));
  const created = slotProposal.structuredContent;
  const stagedSlot = (
    await invoke(
      "get_change_set",
      { change_set_id: created.change_set_id },
      access,
    )
  ).body.result.structuredContent.groups.find(
    (g: { title: string }) => g.title === "新設受付",
  );
  assert.deepEqual(
    stagedSlot.fields
      .filter((f: { label: string }) => f.label === "担当者")
      .map((f: { after: string }) => f.after.split(" ")[0]),
    ["山田", "田中"],
  );
  const countSlots = () =>
    db
      .prepare("SELECT COUNT(*) AS n FROM sessions WHERE title='新設受付'")
      .first("n");
  assert.equal(await countSlots(), 0);
  const applyNew = () =>
    request(
      env,
      "/api/change-sets/" + created.change_set_id + "/revisions/1/apply",
      "POST",
      {},
      admin,
    );
  await db.prepare("UPDATE staffs SET english_ok=0 WHERE id=2").run();
  assert.equal((await applyNew()).status, 409);
  assert.equal(await countSlots(), 0);
  await db.prepare("UPDATE staffs SET english_ok=1 WHERE id=2").run();
  await db.prepare("UPDATE staffs SET max_hours=0 WHERE id=2").run();
  assert.equal((await applyNew()).status, 409);
  assert.equal(await countSlots(), 0);
  await db.prepare("UPDATE staffs SET max_hours=8 WHERE id=2").run();
  assert.equal((await applyNew()).status, 200);
  assert.equal(await countSlots(), 1);
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT staff_id FROM assignments JOIN sessions ON sessions.id=session_id WHERE title='新設受付' ORDER BY staff_id",
        )
        .all()
    ).results,
    [{ staff_id: 1 }, { staff_id: 2 }],
  );
  const operations = Array.from({ length: 80 }, (_, i) => ({
    type: "create_session",
    kind: "volunteer",
    title: "上限検証" + i,
    start_time: "2030-06-13T14:00",
    end_time: "2030-06-13T14:30",
    room_id: 1,
    required_staff: 0,
  }));
  async function stageBatch(
    ops: typeof operations,
    revision?: { change_set_id: string; expected_revision: number },
  ) {
    return (
      await invoke(
        "stage_change_set",
        {
          title: "80操作の受付枠",
          request_id: randomUUID(),
          operations: ops,
          ...revision,
        },
        access,
      )
    ).body;
  }
  const tooMany = await stageBatch([...operations, operations[0]]);
  assert.ok(tooMany.result?.isError || tooMany.error);
  const batch = (await stageBatch(operations)).result.structuredContent
    .change_set_id;
  const decide = (
    proposal: string,
    rev: number,
    action: "apply" | "reject",
    identity = admin,
  ) =>
    request(
      env,
      `/api/change-sets/${proposal}/revisions/${rev}/${action}`,
      "POST",
      {},
      identity,
    );
  assert.equal((await decide(batch, 1, "reject", staff)).status, 403);
  assert.equal((await decide(batch, 1, "reject", "")).status, 401);
  assert.equal((await decide(id, 1, "reject")).status, 409);
  assert.equal((await decide(id, 2, "reject")).status, 409);
  assert.equal((await decide(batch, 1, "reject")).status, 200);
  assert.equal((await decide(batch, 1, "reject")).status, 200);
  assert.equal((await decide(batch, 1, "apply")).status, 409);
  assert.ok(
    (
      await stageBatch(operations, {
        change_set_id: batch,
        expected_revision: 1,
      })
    ).result.isError,
  );
  assert.equal(
    (await invoke("get_change_set", { change_set_id: batch }, access)).body
      .result.structuredContent.status,
    "rejected",
  );
  const countBatch = () =>
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM sessions WHERE title LIKE '上限検証%'",
      )
      .first("n");
  assert.equal(await countBatch(), 0);
  const approved = (await stageBatch(operations)).result.structuredContent
    .change_set_id;
  assert.equal((await decide(approved, 1, "apply")).status, 200);
  assert.equal(await countBatch(), 80);
  assert.equal((await decide(approved, 1, "reject")).status, 409);
  const racing = (await stageBatch([{ ...operations[0], title: "同時決定" }]))
    .result.structuredContent.change_set_id;
  const [a, b] = await Promise.all([
    decide(racing, 1, "apply"),
    decide(racing, 1, "reject"),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(
    await db
      .prepare("SELECT COUNT(*) AS n FROM sessions WHERE title='同時決定'")
      .first("n"),
    a.ok ? 1 : 0,
  );
  await db.prepare("UPDATE login_accounts SET active=0 WHERE id=1").run();
  assert.equal(
    (await invoke("get_change_set", { change_set_id: id }, access)).response
      .status,
    401,
  );
});
