// Playwright webServer. Each run owns a new local D1, R2 and set of browser sessions.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visualFixtureOrigin } from "./visual-origin.mjs";
import { emailCodeVerifier } from "../lib/email-login-code.ts";
import { loginEmail } from "../lib/login-email.ts";

const web = fileURLToPath(new URL("../", import.meta.url));
const origin = visualFixtureOrigin();

await access(join(web, ".open-next/worker.js"));
const probe = createServer();
probe.listen(Number(origin.port), origin.hostname);
await once(probe, "listening");
await new Promise((resolve) => probe.close(resolve));

const state = await mkdtemp(join(tmpdir(), "scheduler-visual-"));
const configFile = join(state, "wrangler.json");
const persistence = join(state, "persistence");
const auth = join(web, ".e2e");
const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => abort.abort());

async function wrangler(args) {
  const child = spawn(
    join(web, "node_modules/.bin/wrangler"),
    [...args, "--config", configFile, "--local", "--persist-to", persistence],
    {
      cwd: web,
      // The temporary configuration reads no deployment secrets or project .dev.vars.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
        XDG_CONFIG_HOME: join(state, "config"),
        WRANGLER_REGISTRY_PATH: join(state, "registry"),
        WRANGLER_LOG_PATH: join(state, "logs"),
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
      },
      stdio: "inherit",
      signal: abort.signal,
    },
  );
  const [status] = await once(child, "exit");
  if (status !== 0)
    throw Error("Wrangler failed during " + args.slice(0, 2).join(" "));
}

const identities = [
  { file: "staff", account: 1 },
  { file: "admin", account: 2 },
  { file: "admin-preview", account: 2 },
  { file: "member-editor", account: 5 },
  { file: "rated-editor", account: 6 },
];
const inboxes = [
  ["desktop", "staff@example.test"],
  ["mobile", "editor@example.test"],
  ["mobile-webkit", "rated-editor@example.test"],
];
const digest = (s) => createHash("sha256").update(s).digest("hex");

try {
  const base = JSON.parse(await readFile(join(web, "wrangler.json"), "utf8"));
  const config = {
    name: "scheduler-visual-fixture",
    main: join(web, "worker.ts"),
    compatibility_date: base.compatibility_date,
    compatibility_flags: base.compatibility_flags,
    assets: { directory: join(web, ".open-next/assets"), binding: "ASSETS" },
    d1_databases: [
      {
        binding: "DB",
        database_name: "scheduler-visual-fixture",
        database_id: "00000000-0000-4000-8000-000000000099",
        migrations_dir: "migrations",
      },
    ],
    r2_buckets: [
      { binding: "STORAGE", bucket_name: "scheduler-visual-fixture" },
    ],
    images: { binding: "IMAGES" },
    vars: { APP_ORIGIN: origin.origin, DEVELOPMENT_ROLE_SWITCH: "1", MCP_CLIENT_SECRET: "local-fixture-client" },
  };
  await symlink(join(web, "migrations"), join(state, "migrations"), "dir");
  await writeFile(configFile, JSON.stringify(config));
  await writeFile(join(state, ".dev.vars"), "");
  await wrangler(["d1", "migrations", "apply", "DB"]);
  const sql = [
    await readFile(new URL("visual-fixture.sql", import.meta.url), "utf8"),
  ];
  const expires = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
  await mkdir(auth, { recursive: true, mode: 0o700 });
  for (const { account, file } of identities) {
    const raw = randomBytes(32).toString("hex");
    sql.push(`INSERT INTO login_sessions (token_hash,account_id,expires_at,email)
      SELECT '${digest(raw)}',id,${expires},email FROM login_accounts WHERE id=${account};`);
    const cookie = {
      domain: origin.hostname,
      path: "/",
      sameSite: "Lax",
      secure: true,
      expires,
    };
    const storageState = {
      cookies: [
        { ...cookie, name: "es_session", value: raw, httpOnly: true },
        {
          ...cookie,
          name: "es_offline",
          value: digest("offline:" + raw),
          httpOnly: false,
        },
      ],
      origins: [],
    };
    await writeFile(join(auth, file + ".json"), JSON.stringify(storageState), {
      mode: 0o600,
    });
  }
  // Each browser redeems its own synthetic inbox code against the real Worker.
  for (const [project, email] of inboxes) {
    const raw = randomBytes(32).toString("hex");
    const tokenHash = digest(raw);
    const code = "0" + randomInt(10_000_000).toString().padStart(7, "0");
    const verifier = await emailCodeVerifier(email, tokenHash, code);
    sql.push(`INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at,code_verifier)
      SELECT '${tokenHash}',account_id,email,unixepoch(),${expires},'${verifier}'
      FROM login_account_emails WHERE email='${email}';`);
    const { html } = loginEmail(origin.origin + "/login#token=" + raw, code);
    await writeFile(
      join(auth, project + "-inbox.json"),
      JSON.stringify({ email, html }),
      { mode: 0o600 },
    );
  }
  const file = join(state, "fixture.sql");
  await writeFile(file, sql.join("\n"), { mode: 0o600 });
  await wrangler(["d1", "execute", "DB", "--file", file]);

  // A geometric 32 × 32 silhouette exercises the authenticated R2 image path.
  const avatar = join(state, "avatar.png");
  await writeFile(
    avatar,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAeUlEQVR4nO3UzQ2AIAyGYUZiF4dxWRbw7gDcCNH+fKWimDTplfdJSCGV45w6KYAAusnb3uZhoE9bGR3g6qDxNSDXESMAL/D/LZIN5OwaX4VnFgOs9wMBE7cIeWUqwwJ4XTZowFoXDAIYq3PGFfDUSeNdwF+/GwGoQAV9ZqDFjz6dmAAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  await wrangler([
    "r2",
    "object",
    "put",
    "scheduler-visual-fixture/uploads/e2e-avatar.png",
    "--file",
    avatar,
    "--content-type",
    "image/png",
  ]);
  await wrangler([
    "dev",
    "--local-protocol",
    "https",
    "--ip",
    origin.hostname,
    "--port",
    origin.port,
    "--inspector-port",
    "0",
    "--show-interactive-dev-session=false",
  ]);
} catch (error) {
  if (!abort.signal.aborted) throw error;
} finally {
  const authFiles = [
    ...identities.map(({ file }) => file),
    ...inboxes.map(([project]) => project + "-inbox"),
  ];
  await Promise.all(authFiles.map((file) => rm(join(auth, file + ".json"), { force: true })));
  await rm(state, { recursive: true, force: true });
}
