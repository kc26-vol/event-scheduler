import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { digest } from "./accounts";
import { appOrigin } from "./app-origin";
import { manualCandidates } from "./assign";
import { check, snapshot, view, type Bindings } from "./db";
import {
  proposalInput,
  proposalOutput,
  readProposal,
  stageProposal,
} from "./change-sets";
import { mcpClients, scope } from "./mcp-auth";

function result<T extends Record<string, unknown>>(
  data: T,
  text = JSON.stringify(data),
) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text }],
  };
}
function proposalResult(data: z.infer<typeof proposalOutput>) {
  const status = {
    pending_review: "確認待ち",
    superseded: "新版あり",
    applied: "適用済み",
    rejected: "棄却済み",
  }[data.status];
  return result(
    data,
    `変更案「${data.summary}」第${data.revision}版（${status}）。[変更内容を確認する](${data.review_url})`,
  );
}
export async function mcp(req: Request, env: Bindings) {
  const clients = mcpClients(env);
  check(clients.length, "MCP 接続が設定されていません", 503);
  if (req.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const origin = appOrigin(env),
    resource = origin + "/mcp";
  const browser = req.headers.get("Origin");
  check(
    !browser ||
      browser === origin ||
      clients.some((c) => new URL(c.callback).origin === browser),
    "Origin mismatch",
    403,
  );
  const message = (await req.json()) as { method?: string } | null;
  const bearer = /^Bearer ([a-f\d]{64})$/i.exec(
    req.headers.get("Authorization") || "",
  );
  const actor =
    bearer &&
    (await env.DB.prepare(
      `SELECT actor FROM mcp_grants JOIN login_accounts ON id=actor WHERE
    access_hash=? AND resource=? AND redirect_uri IN (${clients.map(() => "?").join(",")}) AND access_until>unixepoch() AND active=1 AND role='admin'`,
    )
      .bind(digest(bearer[1]), resource, ...clients.map((c) => c.callback))
      .first<number>("actor"));
  if (
    !actor &&
    (req.headers.has("Authorization") ||
      ![
        "initialize",
        "notifications/initialized",
        "ping",
        "tools/list",
      ].includes(message?.method ?? ""))
  )
    return Response.json(
      { error: "unauthorized" },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scope}"`,
        },
      },
    );
  const server = new McpServer(
    { name: "event-scheduler", version: "1.0.0" },
    {
      instructions:
        "Stage requested edits as a single proposal. After saving, show the exact review_url as a clickable link. Only an administrator on the review page can apply a proposal.",
    },
  );
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
  const _meta = { securitySchemes: [{ type: "oauth2", scopes: [scope] }] };
  const catalog = async () =>
    view((await snapshot(env.DB)).rows, "event", {
      includeAdminAssignmentConstraints: true,
    });
  server.registerTool(
    "get_event_catalog",
    {
      title: "開催日・会場・分類を参照",
      description:
        "Look up event days, rooms, categories and groups before staging edits.",
      inputSchema: z.strictObject({}),
      annotations,
      _meta,
    },
    async () => {
      const d = await catalog();
      return result({
        days: d.eventDays,
        rooms: d.rooms,
        categories: d.categories,
        groups: d.groups,
      });
    },
  );
  server.registerTool(
    "list_sessions",
    {
      title: "枠・担当を検索",
      description:
        "Find sessions and volunteer shifts, current staffing and IDs. Use next_offset for further pages.",
      inputSchema: z.strictObject({
        date: z.iso.date().optional(),
        query: z.string().max(200).optional(),
        room_id: z.int().positive().optional(),
        offset: z.int().nonnegative().default(0),
      }),
      annotations,
      _meta,
    },
    async ({ date, query, room_id, offset }) => {
      const d = await catalog();
      const sessions = d.sessions.filter(
        (s) =>
          (!date || s.event_date === date) &&
          (!query || s.title.toLowerCase().includes(query.toLowerCase())) &&
          (!room_id || s.room_id === room_id),
      );
      return result({
        sessions: sessions.slice(offset, offset + 50).map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description,
          kind: s.kind,
          category: s.category,
          group_id: s.group_id,
          english_required: s.english_required,
          start_time: s.start_time,
          end_time: s.end_time,
          room_id: s.room_id,
          room_name: s.room?.name,
          required_staff: s.required_staff,
          required_english_staff: s.required_english_staff,
          assignments: d.assignments
            .filter((a) => a.session_id === s.id)
            .map((a) => ({
              staff_id: a.staff_id,
              name: d.staffs.find((v) => v.id === a.staff_id)?.name,
              role: a.role,
            })),
        })),
        next_offset: offset + 50 < sessions.length ? offset + 50 : null,
      });
    },
  );
  server.registerTool(
    "list_staff",
    {
      title: "担当者を検索",
      description:
        "Look up staff IDs by name to assign named staff when creating a new shift slot.",
      inputSchema: z.strictObject({ query: z.string().trim().min(1).max(200) }),
      annotations,
      _meta,
    },
    async ({ query }) => {
      const d = await catalog();
      return result({
        staff: d.staffs
          .filter((s) => s.name.toLowerCase().includes(query.toLowerCase()))
          .map((s) => ({ staff_id: s.id, name: s.name, roles: s.role })),
      });
    },
  );
  server.registerTool(
    "list_assignment_candidates",
    {
      title: "配置候補を確認",
      description:
        "Find eligible staff for a session. Distinguishes confirmed availability and unanswered availability.",
      inputSchema: z.strictObject({ session_id: z.int().positive() }),
      annotations,
      _meta,
    },
    async ({ session_id }) => {
      const d = await catalog();
      const s = d.sessions.find((r) => r.id === session_id);
      check(s, "枠が見つかりません", 404);
      const candidates = manualCandidates(d, s);
      const brief = (c: (typeof candidates.confirmed)[number]) => ({
        staff_id: c.staff.id,
        name: c.staff.name,
        preference_priority: c.preferencePriority,
      });
      return result({
        confirmed: candidates.confirmed.map(brief),
        unanswered: candidates.unanswered.map(brief),
        reason: candidates.reason,
      });
    },
  );
  server.registerTool(
    "stage_change_set",
    {
      title: "変更案を保存",
      description:
        "Stage requested schedule edits for review. For new shift slots use create_session with kind volunteer. Set staff_ids for named staff or auto_fill to fill remaining positions in the same proposal. Return the exact review_url as a clickable link after saving. Describe pending_review as awaiting admin approval. Only the review page can apply changes.",
      inputSchema: proposalInput,
      outputSchema: proposalOutput,
      annotations: {
        ...annotations,
        readOnlyHint: false,
        idempotentHint: true,
      },
      _meta,
    },
    async (input) =>
      proposalResult(
        proposalOutput.parse(await stageProposal(env, actor!, input)),
      ),
  );
  server.registerTool(
    "get_change_set",
    {
      title: "変更案の状態を確認",
      description:
        "Check the latest status or a particular revision and show the returned review link.",
      inputSchema: z.strictObject({
        change_set_id: z.uuid(),
        revision: z.int().positive().optional(),
      }),
      outputSchema: proposalOutput.extend({
        groups: z.array(
          z.object({
            key: z.string(),
            title: z.string(),
            context: z.string(),
            fields: z.array(
              z.object({
                key: z.string(),
                label: z.string(),
                before: z.string().nullable(),
                after: z.string().nullable(),
              }),
            ),
            impact: z.array(z.string()),
            shortage: z.boolean(),
          }),
        ),
      }),
      annotations,
      _meta,
    },
    async ({ change_set_id, revision }) =>
      proposalResult(await readProposal(env, change_set_id, revision)),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req, { parsedBody: message });
  } finally {
    await server.close();
  }
}
