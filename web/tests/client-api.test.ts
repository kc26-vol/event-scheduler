import assert from "node:assert/strict";
import test from "node:test";
import { api, ApiError } from "../components/client";

test("an expired request starts sign-in and retains its status for the submitting form", async (t) => {
  const destinations: string[] = [];
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { assign: (path: string) => destinations.push(path) },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "location");
  });
  let status = 401;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ detail: "既に更新されています" }, { status }),
  );

  const submit = () => api("/api/shift-preferences?view=live", "PUT", {});
  await assert.rejects(
    submit,
    (error) =>
      error instanceof ApiError &&
      error.status === 401 &&
      error.message === "ログインが必要です",
  );
  assert.deepEqual(destinations, ["/login"]);

  status = 409;
  await assert.rejects(
    submit,
    (error) =>
      error instanceof ApiError &&
      error.status === 409 &&
      error.message === "既に更新されています",
  );
  assert.deepEqual(destinations, ["/login"]);
});
