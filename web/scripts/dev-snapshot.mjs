import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 3) {
  console.error("Usage: node scripts/dev-snapshot.mjs <snapshot-directory>");
  process.exit(1);
}
const web = process.cwd();
const nextConfig = fileURLToPath(new URL("../next.config.ts", import.meta.url));
const snapshot = await realpath(process.argv[2]);
const config = JSON.parse(
  await readFile(join(snapshot, "wrangler.json"), "utf8"),
);
const origin = new URL(config.vars.APP_ORIGIN);
if (
  origin.origin !== config.vars.APP_ORIGIN ||
  origin.protocol !== "http:" ||
  origin.hostname !== "127.0.0.1" ||
  !origin.port
) {
  throw Error(
    "Snapshot APP_ORIGIN must be an HTTP origin on 127.0.0.1 with a port.",
  );
}
await access(join(snapshot, "state", "v3", "d1"));

// Next also generates next-env.d.ts and can update tsconfig.json at the project root.
const dev = await mkdtemp(join(snapshot, "dev-"));
// Next's route watcher needs real directories. Link each route file for live edits.
await mkdir(join(dev, "app"));
for (const file of await readdir(join(web, "app"), {
  recursive: true,
  withFileTypes: true,
})) {
  const source = join(file.parentPath, file.name);
  const destination = join(dev, relative(web, source));
  if (file.isDirectory()) await mkdir(destination, { recursive: true });
  else await symlink(source, destination);
}
for (const name of [
  "components",
  "lib",
  "public",
  "node_modules",
  "package.json",
]) {
  await symlink(join(web, name), join(dev, name));
}
await symlink(nextConfig, join(dev, "next.config.ts"));
await copyFile(join(web, "tsconfig.json"), join(dev, "tsconfig.json"));
const server = spawn(
  process.execPath,
  [
    join(web, "node_modules/next/dist/bin/next"),
    "dev",
    "--webpack",
    "--hostname",
    origin.hostname,
    "--port",
    origin.port,
  ],
  {
    cwd: dev,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      NEXT_TELEMETRY_DISABLED: "1",
      CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
      SCHEDULER_LOCAL_SNAPSHOT: snapshot,
    },
    stdio: "inherit",
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.kill(signal));
}
try {
  const [status, signal] = await once(server, "exit");
  process.exitCode = status ?? (signal === "SIGINT" ? 130 : 1);
} finally {
  await rm(dev, { recursive: true, force: true });
}
