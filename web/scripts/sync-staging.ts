import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { emailAddress } from "../lib/accounts";
import {
  maskedAddress,
  productionOrigin,
  stagingOrigin,
  type SyncAccount,
} from "../lib/staging-sync";

function maskDirectory(source: unknown, mailbox: string) {
  if (!Array.isArray(source))
    throw Error("Invalid production account directory.");
  const addresses = new Map<string, string>();
  const accounts: SyncAccount[] = source.map((a) => {
    const primary = emailAddress(a.email);
    if (!Array.isArray(a.emails)) throw Error("Invalid account aliases.");
    const emails: string[] = a.emails.map(emailAddress);
    if (!emails.includes(primary) || new Set(emails).size !== emails.length)
      throw Error("Invalid account aliases.");
    const ordered = [
      primary,
      ...emails.filter((email) => email !== primary).sort(),
    ];
    const masked = ordered.map((email, index) => {
      if (addresses.has(email))
        throw Error("Address belongs to multiple accounts.");
      const alias = maskedAddress(mailbox, index ? `${a.id}-${index}` : a.id);
      addresses.set(email, alias);
      return alias;
    });
    return {
      id: a.id,
      role: a.role,
      active: a.active,
      registered: a.registered,
      staff_id: a.staff_id,
      aliases: masked.slice(1),
    };
  });
  return { accounts, addresses };
}

function maskArchive(
  bytes: Uint8Array,
  addresses: Map<string, string>,
  mailbox: string,
) {
  let size = 0;
  const files = unzipSync(bytes, {
    filter: (entry) => {
      size += entry.originalSize;
      if (size > 32 * 1024 * 1024)
        throw Error("Production backup exceeds the supported size.");
      return true;
    },
  });
  if (!files["data.json"]) throw Error("Invalid event archive.");
  const known = Array.from(addresses.keys())
    .sort((a, b) => b.length - a.length)
    .map((address) => address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Also mask contact addresses typed into notes, descriptions or profile fields.
  const addressInText =
    /[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)+/u;
  // If we see an address-like domain the matcher cannot safely mask (for example
  // a quoted local part or a Unicode dot separator), stop before posting the ZIP.
  const unresolvedAt =
    /(?<=[^\s<(@])@(?=[\p{L}\p{M}\p{N}_-]+[.。．｡][\p{L}\p{N}]|\[)/u;
  const pattern = new RegExp(
    [...known, addressInText.source, unresolvedAt.source].join("|"),
    "giu",
  );
  const data = JSON.parse(strFromU8(files["data.json"]), (_, value) =>
    typeof value !== "string" || !value.includes("@")
      ? value
      : value.replace(pattern, (match) => {
          if (match === "@")
            throw Error(
              "An unrecognized email address remains in the event text. Staging was not updated.",
            );
          const email = match.toLowerCase();
          return (
            addresses.get(email) ??
            maskedAddress(
              mailbox,
              "contact-" +
                createHash("sha256").update(email).digest("hex").slice(0, 20),
            )
          );
        }),
  );
  if (data.version !== 6)
    throw Error("Expected a full production backup with images.");
  files["data.json"] = strToU8(JSON.stringify(data));
  return new Blob([new Uint8Array(zipSync(files, { level: 1 })).buffer], {
    type: "application/zip",
  });
}

export async function syncStaging(
  prodSession: string,
  stgSession: string,
  mailbox: string,
  request = fetch,
) {
  if (
    ![prodSession, stgSession].every((s) => /^[0-9a-f]{64}$/.test(s)) ||
    prodSession === stgSession
  )
    throw Error(
      "Set separate PROD_SESSION and STAGING_SESSION administrator session values.",
    );
  const productionGet = (path: "/api/accounts" | "/api/export/backup") =>
    request(productionOrigin + path, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: { Cookie: "es_session=" + prodSession },
    });
  const stageUrl = stagingOrigin + "/api/staging-sync";
  const headers = { Cookie: "es_session=" + stgSession, Origin: stagingOrigin };
  const checked = (res: Response, step: string) => {
    if (!res.ok) throw Error(step + " failed (HTTP " + res.status + ").");
    return res;
  };
  const target = await checked(
    await request(stageUrl, { method: "GET", redirect: "error", headers }),
    "Staging preflight",
  ).json<{ target: string; revision: number; mailbox: string }>();
  if (
    !mailbox ||
    target.mailbox !== mailbox ||
    target.target !== "staging" ||
    !Number.isSafeInteger(target.revision) ||
    target.revision < 0
  )
    throw Error(
      "Staging did not confirm the destination, STAGING_MAILBOX and revision.",
    );
  const roster = async () =>
    checked(
      await productionGet("/api/accounts"),
      "Production directory read",
    ).json();
  const before = await roster();
  const archive = checked(
    await productionGet("/api/export/backup"),
    "Production backup read",
  );
  const bytes = new Uint8Array(await archive.arrayBuffer());
  if (JSON.stringify(before) !== JSON.stringify(await roster()))
    throw Error(
      "The production roster changed during export. Run the sync again.",
    );
  const { accounts, addresses } = maskDirectory(before, mailbox);
  const body = new FormData();
  body.set("file", maskArchive(bytes, addresses, mailbox), "staging.zip");
  body.set("directory", JSON.stringify(accounts));
  body.set("mailbox", mailbox);
  body.set("revision", String(target.revision));
  const result = await checked(
    await request(stageUrl, {
      method: "POST",
      redirect: "error",
      headers,
      body,
    }),
    "Staging sync",
  ).json<{
    status: string;
    sessions: number;
    staffs: number;
    assignments: number;
  }>();
  if (result.status !== "ok") throw Error("Staging did not confirm the sync.");
  return {
    sessions: result.sessions,
    staffs: result.staffs,
    assignments: result.assignments,
    accounts: accounts.length,
    adminEmails: accounts
      .filter((a) => a.active && a.role === "admin")
      .map((a) => maskedAddress(mailbox, a.id)),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  syncStaging(
    process.env.PROD_SESSION ?? "",
    process.env.STAGING_SESSION ?? "",
    process.env.STAGING_MAILBOX ?? "",
  )
    .then((counts) => console.log(JSON.stringify(counts, null, 2)))
    .catch((error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
