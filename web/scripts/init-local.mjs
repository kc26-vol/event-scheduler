import { execSync, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const options = { stdio: "inherit" };
try {
  // Package scripts put the project's Wrangler binary on PATH.
  execSync("wrangler d1 migrations apply DB --local", options);
  execFileSync(process.execPath, ["scripts/seed-admin.mjs", "--local"], options);
  if (existsSync(new URL("../../local-data/members.csv", import.meta.url))) {
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/import-local-members.ts", "--apply"],
      options,
    );
  }
} catch (error) {
  if (error.status == null) console.error(error.message);
  process.exitCode = error.status || 1;
}
