import { eventDateTime, activityTimestamp } from "./event-time";
import type { DutySlot } from "./duty-timeline";
import { cookie, currentAccount, digest } from "./accounts";
import { accountRoute, directoryRoute } from "./account-routes";
import { checkStaging, stagingMailbox, stagingOrigin } from "./staging-sync";
import { responseStatus } from "./response-status";
import { memberAvatar } from "./member-avatar";
import { speakerPortrait } from "./speaker-portrait";
import { notificationPreferences } from "./notification-preferences";
import { shiftPushSubscription } from "./shift-push-subscription";
import { memberProfileRoute } from "./member-profile";
import { participantRead, participantRows } from "./visibility";
import {
  check,
  HttpError,
  snapshot,
  write,
  tables,
  settings,
  putSetting,
  view,
  type Bindings,
} from "./db";
import { resources, readonlySettings, bodyOf } from "./resources";
import { memberTodoCount, preferenceRoute } from "./shift-preferences";
import { previewPreferences } from "./shift-preview";
import { publishing } from "./publish";
import { mailCampaignRoute } from "./mail-campaigns";
import {
  backup,
  binary,
  restore,
  createArchive,
  backupConfig,
  nextBackup,
} from "./backup";

function requestedBackupMode(req: Request) {
  const mode = new URL(req.url).searchParams.get("mode") ?? "full";
  check(
    mode === "full" || mode === "data-only",
    "バックアップ形式を確認してください",
  );
  return mode;
}

export async function handle(
  req: Request,
  env: Bindings,
  path: string[],
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  const response = await dispatch(req, env, path, ctx);
  if (path[0] !== "public") {
    // Redirects may have immutable headers; preserve all Set-Cookie values.
    const result = new Response(response.body, response);
    const portrait = (path[0] === "uploads" && response.headers.has("ETag")) ||
      (path[0] === "api" && path[1] === "speaker-portrait");
    if (!portrait || !(response.ok || response.status === 304))
      result.headers.set("Cache-Control", "private, no-store");
    return result;
  }
  return response;
}

async function dispatch(
  req: Request,
  env: Bindings,
  path: string[],
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  try {
    if (path.length === 1 && path[0] === "mcp")
      return await (await import("./mcp")).mcp(req, env);
    if (path[0] === "oauth" || path[0] === ".well-known")
      return await (
        await import("./mcp-auth")
      ).mcpOAuth(req, env, "/" + path.join("/"));
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.headers.get("origin");
      const url = new URL(req.url);
      // NextURL normalizes loopback IPs to localhost. Host retains the incoming authority.
      const host = req.headers.get("host");
      check(
        !origin ||
          origin === url.origin ||
          (host && origin === url.protocol + "//" + host),
        "Origin mismatch",
        403,
      );
    }
    const [prefix, area, ...parts] = path,
      route = parts.join("/");
    if (prefix === "public" && area === "api")
      return await publishing(req, env, parts, true);
    if (env.GEOIP_ENABLED === "1")
      check(req.headers.get("cf-ipcountry") === "JP", "Access restricted", 403);
    if (prefix === "auth" && !parts.length)
      return await accountRoute(req, env, area, ctx);
    if (
      prefix === "api" &&
      area === "health" &&
      !route &&
      req.method === "GET"
    ) {
      await env.DB.prepare(
        "SELECT version FROM scheduler_revision WHERE id=1",
      ).first();
      return Response.json(
        { status: "ok" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const account = await currentAccount(req, env);
    check(account, "ログインが必要です", 401);
    const admin = account.role === "admin";
    if (prefix === "uploads" && !route && req.method === "GET") {
      check(/^[\w.-]+\.(png|gif|jpe?g|webp)$/i.test(area), "Not found", 404);
      const url = "/uploads/" + area;
      const membership = await env.DB.prepare(
        `SELECT CASE
          WHEN EXISTS(SELECT 1 FROM staffs WHERE photo=?1) THEN 'avatar'
          WHEN ?2 THEN 'upload'
          WHEN EXISTS(SELECT 1 FROM sessions WHERE speaker_photo=?1)
            OR EXISTS(SELECT 1 FROM sessions s, json_each(s.speakers_json) p
                      WHERE json_extract(p.value,'$.photo_url')=?1)
            OR EXISTS(SELECT 1 FROM lt_talks WHERE speaker_photo=?1)
            OR EXISTS(SELECT 1 FROM venue_maps WHERE image=?1) THEN 'upload'
          END AS kind`,
      ).bind(url, admin ? 1 : 0).first<string>("kind");
      check(membership, "Not found", 404);
      if (membership === "avatar") return await memberAvatar(req, env.STORAGE, area);
      const object = await env.STORAGE.get("uploads/" + area);
      check(object, "Not found", 404);
      return new Response(object.body, {
        headers: {
          "Content-Type":
            object.httpMetadata?.contentType ||
            "image/" + area.split(".").pop()?.replace("jpg", "jpeg"),
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    check(prefix === "api", "Not found", 404);
    if (area === "todo-count" && !parts.length) {
      check(req.method === "GET", "Method not allowed", 405);
      if (account.previewMode)
        return await previewPreferences(req, env.DB, account.previewMode, true);
      return Response.json(await memberTodoCount(env.DB, account.staff_id));
    }
    if (area === "attendance" && !parts.length) {
      check(req.method === "GET", "Method not allowed", 405);
      const { rows } = await snapshot(env.DB);
      // This shared calendar needs everyone's attendance windows. Use the
      // member projection for the rest, including the linked session details.
      const shared = participantRows(rows, null);
      return Response.json(view({ ...shared, staff_availabilities: rows.staff_availabilities }));
    }
    if (area === "my-duties" && !parts.length && req.method === "GET") {
      if (!account.staff_id) return Response.json([]);
      const { results } = await env.DB.prepare(
        `SELECT title,start_time,end_time FROM sessions s WHERE required_staff=-1 OR
         EXISTS(SELECT 1 FROM assignments a WHERE a.session_id=s.id AND a.staff_id=?) ORDER BY s.id`,
      ).bind(account.staff_id).all<DutySlot>();
      return Response.json(results.map(s => ({
        ...s, start_time: eventDateTime(s.start_time), end_time: eventDateTime(s.end_time),
      })).sort((a,b) => activityTimestamp(a.start_time) - activityTimestamp(b.start_time)));
    }
    if (area === "speaker-portrait")
      return await speakerPortrait(req, env, parts, ctx);
    if (area === "mail-campaigns")
      return await mailCampaignRoute(req, env, account, parts);
    if (area === "notification-preferences")
      return await notificationPreferences(req, env, account, parts);
    if (area === "shift-push")
      return await shiftPushSubscription(req, env, account, parts);
    if (area === "member-profile" && !parts.length)
      return await memberProfileRoute(req, env, account);
    if (!parts.length && area === "shift-preferences") {
      const expectedView = new URL(req.url).searchParams.get("view");
      check(
        expectedView === null ||
          expectedView === (account.previewMode ?? "live"),
        "表示が切り替わりました。ページを再読み込みしてください。",
        409,
      );
      if (account.previewMode)
        return await previewPreferences(req, env.DB, account.previewMode);
    }
    if (
      !parts.length &&
      (area === "shift-preferences" || area === "preference-window")
    )
      return await preferenceRoute(req, env, account, area);
    if (
      (area === "workspace" || area === "offline") &&
      !route &&
      req.method === "GET"
    ) {
      const { rows } = await snapshot(env.DB);
      const fetchedAt = { "X-Schedule-Fetched-At": new Date().toISOString() };
      if (area === "offline") {
        const headers = {
          ...fetchedAt,
          "X-Offline-Scope": digest("offline:" + cookie(req, "es_session")),
        };
        return Response.json(view(participantRows(rows, null, false)), {
          headers,
        });
      }
      if (new URL(req.url).searchParams.get("view") === "members")
        return Response.json(view(participantRows(rows, null)), { headers: fetchedAt });
      return Response.json(admin
        ? view(rows, "event", { includeAdminAssignmentConstraints: true })
        : view(participantRows(rows, account.staff_id)), { headers: fetchedAt });
    }
    if (!admin)
      check(
        req.method === "GET" && participantRead([area, ...parts]),
        "管理者権限が必要です",
        403,
      );
    if (area === "staging-sync" && !route) {
      checkStaging(env);
      check(
        new URL(req.url).origin === stagingOrigin && admin,
        "Not found",
        404,
      );
      const mailbox = await stagingMailbox(env);
      if (req.method === "GET") {
        const revision = await env.DB.prepare(
          "SELECT version FROM scheduler_revision WHERE id=1",
        ).first<number>("version");
        return Response.json({ target: "staging", revision, mailbox });
      }
      check(req.method === "POST", "Method not allowed", 405);
      const form = await req.formData();
      check(
        form.get("mailbox") === mailbox,
        "テスト用メールアドレスが変わりました",
        409,
      );
      const revision = form.get("revision"),
        directory = form.get("directory");
      check(
        typeof revision === "string" &&
          /^\d+$/.test(revision) &&
          Number.isSafeInteger(Number(revision)) &&
          typeof directory === "string",
        "同期データを確認してください",
      );
      return Response.json(
        await restore(env, form.get("file") as File, Number(revision), {
          mailbox,
          sessionHash: digest(cookie(req, "es_session")),
          directory: JSON.parse(directory),
        }),
      );
    }
    if (!route && area === "response-status") {
      check(req.method === "GET", "Method not allowed", 405);
      return Response.json(await responseStatus(req, env.DB, account.id));
    }
    if (area === "accounts")
      return await directoryRoute(req, env, account, parts);
    if (area === "change-sets") {
      check(admin && !account.previewMode, "管理者権限が必要です", 403);
      check(
        req.method === "POST" &&
          req.headers.get("Origin") === new URL(env.APP_ORIGIN!).origin,
        "管理画面から操作してください",
        403,
      );
      const [id, segment, revision, action] = parts;
      check(
        parts.length === 4 &&
          segment === "revisions" &&
          /^[1-9]\d*$/.test(revision) &&
          (action === "apply" || action === "reject"),
        "Not found",
        404,
      );
      const { applyProposal, rejectProposal } = await import("./change-sets");
      const decide = action === "apply" ? applyProposal : rejectProposal;
      return Response.json(
        await decide(
          env,
          account.id,
          digest(cookie(req, "es_session")),
          id,
          Number(revision),
        ),
      );
    }
    if (area === "public-api") return await publishing(req, env, parts);
    const db = env.DB,
      ok = () => Response.json({ status: "ok" });
    if (area === "settings" || area === "export" || area === "backup") {
      const { rows, version } = await snapshot(db),
        config = settings(rows.app_settings);
      if (area === "export" && route === "reset" && req.method === "POST") {
        const b = await bodyOf(req);
        check(b.confirmation === "RESET", "RESET と入力してください");
        await write(db, version, [
          ...tables
            .filter((t) => t !== "app_settings")
            .reverse()
            .map((t) => db.prepare("DELETE FROM " + t)),
          db.prepare(
            "DELETE FROM app_settings WHERE key='app_title' OR key GLOB 'shift_preferences_*'",
          ),
        ]);
        return ok();
      }
      if (area === "settings" && !route) {
        if (req.method === "GET")
          return Response.json(
            Object.fromEntries(
              Object.entries(readonlySettings).map(([k, v]) => [
                k,
                config[k] ?? v,
              ]),
            ),
          );
        check(req.method === "PUT", "Method not allowed", 405);
        const b = (await req.json()) as Record<string, string>;
        if (b.timezone) new Intl.DateTimeFormat("ja", { timeZone: b.timezone });
        await write(
          db,
          version,
          Object.keys(readonlySettings)
            .filter((k) => b[k] != null)
            .map((k) => putSetting(db, k, String(b[k]))),
        );
        return ok();
      }
      if (area === "export") {
        if (route === "excel" && req.method === "GET")
          return await (await import("./excel")).excel(env, view(rows));
        if (route === "backup" && req.method === "GET") {
          const backupMode = requestedBackupMode(req);
          return binary(
            await backup(env, rows, backupMode),
            "application/zip",
            backupMode === "full" ? "backup.zip" : "backup_data.zip",
          );
        }
        if (route === "restore" && req.method === "POST")
          return Response.json(
            await restore(
              env,
              (await req.formData()).get("file") as File,
              version,
            ),
          );
      }
      if (area === "backup" && parts[0] === "auto") {
        const c = backupConfig(config);
        if (route === "auto/settings" && req.method === "GET")
          return Response.json(c);
        if (route === "auto/settings" && req.method === "PUT") {
          const b = (await req.json()) as Record<string, string>;
          check(
            ["daily", "interval"].includes(b.schedule_type) &&
              /^([01]\d|2[0-3]):[0-5]\d$/.test(b.daily_time),
            "時刻を確認してください",
          );
          const updates = {
            enabled: b.enabled ? "1" : "0",
            schedule_type: b.schedule_type,
            daily_time: b.daily_time,
            retention_count: Math.max(1, Number(b.retention_count) || 28),
            interval_minutes: Math.max(10, Number(b.interval_minutes) || 720),
          };
          await write(
            db,
            version,
            Object.entries(updates).map(([k, v]) =>
              putSetting(db, "autobackup_" + k, String(v)),
            ),
          );
          return ok();
        }
        if (route === "auto/run" && req.method === "POST") {
          const backupMode = requestedBackupMode(req);
          return Response.json(
            await createArchive(env, "manual", new Date(), backupMode),
          );
        }
        const history = (
          await db
            .prepare(
              "SELECT id,created_at,size_bytes,trigger,object_key FROM archives WHERE kind='backup' ORDER BY created_at DESC",
            )
            .all<{
              id: string;
              object_key: string;
              created_at: string;
              trigger: string;
            }>()
        ).results;
        if (route === "auto/history" && req.method === "GET")
          return Response.json(
            history.map((h) => ({
              ...h,
              filename: h.object_key.split("/").pop(),
              status: "ok",
            })),
          );
        if (route === "auto/status" && req.method === "GET")
          return Response.json({
            enabled: c.enabled,
            running: c.enabled,
            last_run: history[0]?.created_at ?? null,
            last_status: config.autobackup_error
              ? "error"
              : history.length
                ? "ok"
                : null,
            next_run: nextBackup(
              config,
              history.find((h) => h.trigger === "auto")?.created_at,
            ),
            error: config.autobackup_error || null,
          });
        if (parts[1] === "history") {
          const h = history.find((h) => h.id === parts[2]);
          check(h, "Not found", 404);
          if (parts.length === 3 && req.method === "DELETE") {
            await db
              .prepare("DELETE FROM archives WHERE id=? AND kind='backup'")
              .bind(h.id)
              .run();
            await env.STORAGE.delete(h.object_key);
            return ok();
          }
          if (
            parts.length === 4 &&
            parts[3] === "download" &&
            req.method === "GET"
          ) {
            const object = await env.STORAGE.get(h.object_key);
            check(object, "Not found", 404);
            return new Response(object.body, {
              headers: {
                "Content-Type": "application/zip",
                "Content-Disposition":
                  'attachment; filename="' +
                  h.object_key.split("/").pop() +
                  '"',
              },
            });
          }
        }
      }
      throw new HttpError(404, "Not found");
    }
    return await resources(
      req,
      env,
      [area, ...parts],
      admin ? undefined : account.staff_id,
    );
  } catch (e) {
    if (e instanceof HttpError)
      return Response.json({ detail: e.message }, { status: e.status });
    if (
      e instanceof SyntaxError ||
      e instanceof RangeError ||
      (e as Error).message === "invalid backup ZIP"
    )
      return Response.json(
        { detail: "入力形式が正しくありません" },
        { status: 400 },
      );
    console.error(
      "Scheduler request failed",
      req.method,
      new URL(req.url).pathname,
      (e as Error).name,
    );
    return Response.json(
      { detail: "処理を完了できませんでした" },
      { status: 500 },
    );
  }
}
