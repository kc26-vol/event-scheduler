import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { getPlatformProxy } from "wrangler";
import { emailAddress } from "../lib/accounts";
import { check, write, type Bindings } from "../lib/db";
import { validSlackUserId, validSlackTeamId } from "../lib/member-social";

const headers = ["name", "email", "additional_emails", "slack_user_id"];
type Member = { name: string; emails: string[]; slack: string };
type StaffRow = { id: number; name: string; slack: string };
type AccountRow = {
  id: number;
  role: string;
  active: number;
  staff: number | null;
  emails: string[];
};
const nameKey = (s: string) =>
  s.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

export async function readMembers(csv: string): Promise<Member[]> {
  const book = new ExcelJS.Workbook();
  const sheet = await book.csv.read(
    Readable.from([csv.replace(/^\uFEFF/, "")]),
    {
      map: (v: string) => v,
      parserOptions: { ignoreEmpty: true },
    },
  );
  const columns = (row: ExcelJS.Row) =>
    Array.from({ length: Math.max(headers.length, row.cellCount) }, (_, i) =>
      row.getCell(i + 1).text.trim(),
    );
  check(
    JSON.stringify(columns(sheet.getRow(1))) === JSON.stringify(headers),
    "名簿CSVの見出しを確認してください",
  );
  const people: Member[] = [];
  const emailsSeen = new Set<string>();
  const slackSeen = new Set<string>();
  for (let i = 2; i <= sheet.rowCount; i++) {
    const cells = columns(sheet.getRow(i));
    const [name, primary, aliases, slack] = cells;
    check(
      cells.length === headers.length &&
        name &&
        primary &&
        (!slack || validSlackUserId(slack)),
      "名簿CSVの必須項目かSlack IDが不正です",
    );
    const emails = [
      ...new Set(
        [primary, ...aliases.split(";").filter(Boolean)].map(emailAddress),
      ),
    ];
    check(
      emails.every((e) => !/[;,]/.test(e) && !emailsSeen.has(e)) &&
        (!slack || !slackSeen.has(slack)),
      "複数の名簿行が同じメールまたはSlack IDを指定しています",
    );
    emails.forEach((e) => emailsSeen.add(e));
    if (slack) slackSeen.add(slack);
    people.push({ name, emails, slack });
  }
  check(people.length, "名簿CSVにメンバーがいません");
  return people;
}

// Also check the login directory at write time. Account edits do not advance the event revision.
const accountState = `SELECT json_group_array(json_object('id', a.id, 'role', a.role, 'active', a.active,
  'staff', a.staff_id, 'emails', json((SELECT json_group_array(email ORDER BY email)
  FROM login_account_emails e WHERE e.account_id=a.id))) ORDER BY a.id) AS value FROM login_accounts a`;

export async function importMembers(
  db: D1Database,
  people: Member[],
  team: string,
  apply: boolean,
) {
  check(!team || validSlackTeamId(team), "SlackワークスペースIDが不正です");
  const [state, directory, staffRows, teamRow] = await db.batch([
    db.prepare("SELECT version FROM scheduler_revision WHERE id=1"),
    db.prepare(accountState),
    db.prepare("SELECT id,name,slack_user_id AS slack FROM staffs"),
    db.prepare("SELECT value FROM app_settings WHERE key='slack_team_id'"),
  ]);
  const serialized = (directory.results[0] as { value: string }).value;
  const accounts: AccountRow[] = JSON.parse(serialized);
  const staff = staffRows.results as StaffRow[];
  const previousTeam =
    (teamRow.results[0] as { value: string } | undefined)?.value ?? "";
  check(
    !team || !previousTeam || team === previousTeam,
    "既存のSlackワークスペースIDが異なります",
  );
  check(
    accounts.some((a) => a.role === "admin" && a.active),
    "管理者を初期登録してから名簿を取り込んでください",
  );
  const byEmail = new Map(
    accounts.flatMap((a) => a.emails.map((e) => [e.toLowerCase(), a] as const)),
  );
  const byStaff = new Map(
    accounts.filter((a) => a.staff !== null).map((a) => [a.staff, a]),
  );
  const stats = {
    rows: people.length,
    staffAdded: 0,
    accountsAdded: 0,
    accountsLinked: 0,
    aliasesAdded: 0,
    slackIdsAdded: 0,
    teamSet: 0,
    unchanged: 0,
    conflicts: 0,
    protectedAccounts: 0,
  };
  const changes: D1PreparedStatement[] = [];
  const duplicateNames = new Set(
    people
      .map((p) => nameKey(p.name))
      .filter((n, i, list) => list.indexOf(n) !== i),
  );
  const candidates = people.map((p) => {
    const owners = new Set(
      p.emails.map((e) => byEmail.get(e)).filter((v): v is AccountRow => !!v),
    );
    const slackMatch = p.slack
      ? staff.find((s) => s.slack === p.slack)
      : undefined;
    const slackAccount = slackMatch && byStaff.get(slackMatch.id);
    if (slackAccount) owners.add(slackAccount);
    return { p, owners, slackMatch };
  });
  const claims = new Map<number, number>();
  for (const { owners } of candidates)
    for (const a of owners) claims.set(a.id, (claims.get(a.id) ?? 0) + 1);
  for (const { p, owners, slackMatch } of candidates) {
    const account = owners.values().next().value;
    const linked =
      account?.staff != null
        ? staff.find((s) => s.id === account.staff)
        : undefined;
    const match = linked ?? slackMatch;
    // A name alone cannot identify an existing member or unite accounts.
    if (
      owners.size > 1 ||
      (account && claims.get(account.id)! > 1) ||
      (linked && slackMatch && linked.id !== slackMatch.id) ||
      (match &&
        (nameKey(match.name) !== nameKey(p.name) ||
          (!!p.slack && !!match.slack && match.slack !== p.slack))) ||
      (!match &&
        (duplicateNames.has(nameKey(p.name)) ||
          staff.some((s) => nameKey(s.name) === nameKey(p.name))))
    ) {
      stats.conflicts++;
      continue;
    }
    if (account && (account.role !== "staff" || !account.active)) {
      stats.protectedAccounts++;
      continue;
    }
    const before = changes.length;
    if (!match) {
      changes.push(
        db
          .prepare("INSERT INTO staffs(name,slack_user_id) VALUES(?,?)")
          .bind(p.name, p.slack),
      );
      stats.staffAdded++;
      if (p.slack) stats.slackIdsAdded++;
    } else if (p.slack && !match.slack) {
      changes.push(
        db
          .prepare("UPDATE staffs SET slack_user_id=? WHERE id=?")
          .bind(p.slack, match.id),
      );
      stats.slackIdsAdded++;
    }
    // A freshly inserted staff id is consumed immediately in the same D1 transaction.
    const staffId = match ? "?" : "last_insert_rowid()";
    const args = match ? [match.id] : [];
    if (!account) {
      changes.push(
        db
          .prepare(
            "INSERT INTO login_accounts(email,role,staff_id) VALUES(?,'staff'," +
              staffId +
              ")",
          )
          .bind(p.emails[0], ...args),
      );
      stats.accountsAdded++;
    } else if (account.staff === null) {
      changes.push(
        db
          .prepare(
            "UPDATE login_accounts SET staff_id=" + staffId + " WHERE id=?",
          )
          .bind(...args, account.id),
      );
      stats.accountsLinked++;
    }
    for (const email of p.emails) {
      if (
        account
          ? account.emails.some((e) => e.toLowerCase() === email)
          : email === p.emails[0]
      )
        continue;
      changes.push(
        account
          ? db
              .prepare(
                "INSERT INTO login_account_emails(email,account_id) VALUES(?,?)",
              )
              .bind(email, account.id)
          : db
              .prepare(
                "INSERT INTO login_account_emails(email,account_id) SELECT ?,id FROM login_accounts WHERE email=?",
              )
              .bind(email, p.emails[0]),
      );
      stats.aliasesAdded++;
    }
    if (before === changes.length) stats.unchanged++;
  }
  if (team && !previousTeam) {
    changes.push(
      db
        .prepare(
          "INSERT INTO app_settings(key,value) VALUES ('slack_team_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE app_settings.value=''",
        )
        .bind(team),
    );
    stats.teamSet++;
  }
  if (apply && changes.length) {
    const guard = db
      .prepare(
        "UPDATE scheduler_revision SET version=CASE WHEN (" +
          accountState +
          ")=? THEN version ELSE -1 END WHERE id=1",
      )
      .bind(serialized);
    await write(db, Number((state.results[0] as { version: number }).version), [
      guard,
      ...changes,
    ]);
  }
  return stats;
}

async function main() {
  const args = process.argv.slice(2);
  check(
    args.length === 0 ||
      (args.length === 1 && ["--apply", "--dry-run"].includes(args[0])),
    "名簿取り込みの引数が不正です",
  );
  const apply = args[0] === "--apply";
  const folder = new URL("../../local-data/", import.meta.url);
  const csv = await readFile(new URL("members.csv", folder), "utf8");
  const team = await readFile(
    new URL("slack-team-id.txt", folder),
    "utf8",
  ).catch((e) => {
    if (e.code === "ENOENT") return "";
    throw e;
  });
  const people = await readMembers(csv);
  const platform = await getPlatformProxy<Bindings>({
    configPath: "wrangler.json",
    persist: true,
    remoteBindings: false,
  });
  try {
    console.log(
      JSON.stringify({
        mode: apply ? "apply" : "dry-run",
        ...(await importMembers(platform.env.DB, people, team.trim(), apply)),
      }),
    );
  } finally {
    await platform.dispose();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    // Parser and storage errors can include raw CSV cells or bound SQL parameters.
    console.error(
      "名簿を取り込めませんでした。CSV形式、重複、管理者の初期登録、Slackワークスペース設定を確認してください。",
    );
    process.exitCode = 1;
  });
