import { execFileSync } from "node:child_process";
import { openAsBlob } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { emailAddress } from "../lib/accounts";
import { restore } from "../lib/backup";
import { check, type Bindings } from "../lib/db";

const web = fileURLToPath(new URL("../", import.meta.url));

async function restoreDirectory(db: D1Database, directory: unknown) {
  check(
    Array.isArray(directory),
    "Expected the response from GET /api/accounts.",
  );
  const statements = [
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES ('setup_completed','1')",
    ),
  ];
  let addressCount = 0;
  for (const account of directory) {
    check(
      account &&
        Number.isSafeInteger(account.id) &&
        account.id > 0 &&
        (account.role === "admin" || account.role === "staff") &&
        (account.active === 0 || account.active === 1) &&
        (account.registered === 0 || account.registered === 1) &&
        (account.staff_id === null ||
          (Number.isSafeInteger(account.staff_id) && account.staff_id > 0)) &&
        Array.isArray(account.emails),
      "Invalid account record.",
    );
    const primary = emailAddress(account.email);
    const emails: string[] = account.emails.map(emailAddress);
    check(
      emails.includes(primary) && new Set(emails).size === emails.length,
      "Invalid account addresses.",
    );
    statements.push(
      db
        .prepare(
          "INSERT INTO login_accounts(id,email,role,active,registered,staff_id) VALUES(?,?,?,?,?,?)",
        )
        .bind(
          account.id,
          primary,
          account.role,
          account.active,
          account.registered,
          account.staff_id,
        ),
    );
    // login_primary_email_added already attaches the primary address.
    for (const email of emails) {
      if (email !== primary)
        statements.push(
          db
            .prepare(
              "INSERT INTO login_account_emails(email,account_id) VALUES(?,?)",
            )
            .bind(email, account.id),
        );
    }
    addressCount += emails.length;
  }
  await db.batch(statements);
  return {
    login_accounts: directory.length,
    login_account_emails: addressCount,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 3)
    throw Error(
      "Usage: node --import tsx scripts/import-snapshot.ts <backup.zip> <accounts.json> <new-snapshot-directory>",
    );
  const [archive, roster, target] = args.map((arg) => resolve(arg));
  const [file, directory, base] = await Promise.all([
    openAsBlob(archive),
    readFile(roster, "utf8").then((text): unknown => JSON.parse(text)),
    readFile(join(web, "wrangler.json"), "utf8").then((text) =>
      JSON.parse(text),
    ),
  ]).catch(() => {
    throw Error(
      "Cannot open the event ZIP, account directory JSON, or local Wrangler configuration.",
    );
  });
  const state = join(target, "state");
  const configPath = join(target, "wrangler.import.json");
  const config = {
    name: "event-scheduler-snapshot",
    compatibility_date: base.compatibility_date,
    compatibility_flags: base.compatibility_flags,
    d1_databases: [
      {
        binding: "DB",
        database_name: "event-scheduler-snapshot",
        database_id: "00000000-0000-4000-8000-000000000003",
        migrations_dir: relative(target, join(web, "migrations")),
      },
    ],
    r2_buckets: [
      { binding: "STORAGE", bucket_name: "event-scheduler-snapshot" },
    ],
    images: { binding: "IMAGES" },
    send_email: [{ name: "MAILER" }],
    vars: {
      APP_ORIGIN: "http://127.0.0.1:3100",
      DEVELOPMENT_ROLE_SWITCH: "1",
      AUTH_EMAIL_FROM: "scheduler@example.test",
    },
  };
  // Only remove directories exclusively created by this run, including on retry.
  await mkdir(target, { mode: 0o700 }).catch(() => {
    throw Error(
      "Cannot create the snapshot. Choose a new directory inside an existing writable folder.",
    );
  });
  let stage = "creating local bindings and migrating the database";
  try {
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", {
      mode: 0o600,
    });
    await writeFile(join(target, ".dev.vars"), "", { mode: 0o600 });
    execFileSync(
      join(web, "node_modules/.bin/wrangler"),
      [
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        "--config",
        configPath,
        "--persist-to",
        state,
      ],
      { cwd: web, stdio: "pipe" },
    );
    const platform = await getPlatformProxy<Bindings>({
      configPath,
      envFiles: [join(target, ".dev.vars")],
      remoteBindings: false,
      persist: { path: join(state, "v3") },
    });
    try {
      stage = "restoring the event ZIP and uploaded images";
      const db = platform.env.DB;
      const version = await db
        .prepare("SELECT version FROM scheduler_revision WHERE id=1")
        .first<number>("version");
      check(version !== null, "Missing scheduler revision.");
      const { rooms, sessions, staffs, assignments } = await restore(
        platform.env,
        new File([file], "backup.zip"),
        version,
      );
      stage = "restoring the account directory and staff links";
      const accounts = await restoreDirectory(db, directory);
      stage = "verifying row counts and foreign keys";
      const expected = { rooms, sessions, staffs, assignments, ...accounts };
      const counts = await db.batch<{ count: number }>(
        Object.keys(expected).map((table) =>
          db.prepare("SELECT count(*) AS count FROM " + table),
        ),
      );
      check(
        counts.every(
          (r, i) => r.results[0].count === Object.values(expected)[i],
        ),
        "Restored row counts differ.",
      );
      check(
        !(await db.prepare("PRAGMA foreign_key_check").all()).results.length,
        "Invalid foreign key.",
      );
      await rename(configPath, join(target, "wrangler.json"));
      console.log(JSON.stringify(expected));
    } finally {
      await platform.dispose();
    }
  } catch {
    await rm(target, { recursive: true, force: true });
    // SQL and JSON diagnostics can include email addresses or event details.
    throw Error("Local snapshot import failed while " + stage + ".");
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
