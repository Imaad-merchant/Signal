// node --test api/_ingest.test.mjs  (underscore: Vercel must not deploy this as a function)
// Who the machine route lets in, before it touches the database.
import test from "node:test";
import assert from "node:assert/strict";
import handler from "./ingest.js";

function call({ token, job, method = "GET" } = {}) {
  const out = {};
  const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
  return handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, query: job ? { job } : {}, body: {} }, res).then(() => out);
}

test("Dolphin's token opens calendar items and nothing else", async () => {
  process.env.DEVICE_TOKEN = "worker-secret";
  process.env.DOLPHIN_TOKEN = "dolphin-secret";
  delete process.env.CRON_SECRET;
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ token: "wrong" })).status, 401);
  // The worker's jobs are closed to it.
  for (const job of ["outbox", "commands", undefined]) {
    assert.equal((await call({ token: "dolphin-secret", job })).status, 403);
    assert.equal((await call({ token: "dolphin-secret", job, method: "POST" })).status, 403);
  }
  // Calendar items get past the door (and stop at the database, which a test has none of).
  assert.equal((await call({ token: "dolphin-secret", job: "tasks" })).status, 503);
  // The worker's token does not open the calendar items.
  const worker = await call({ token: "worker-secret", job: "tasks" });
  assert.notEqual(worker.status, 200);
  assert.equal("tasks" in (worker.body || {}), false);
});

test("with no Dolphin token set, nothing new is open", async () => {
  delete process.env.DOLPHIN_TOKEN;
  assert.equal((await call({ token: "", job: "tasks" })).status, 401);
  assert.equal((await call({ token: "undefined", job: "tasks" })).status, 401);
});
