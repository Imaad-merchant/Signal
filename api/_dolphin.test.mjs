// node --test api/_dolphin.test.mjs  (underscore: Vercel must not deploy this as a function)
// Who and what goes to Dolphin, and that any failure means "ask Claude".
import test from "node:test";
import assert from "node:assert/strict";
import { askDolphin, callAI, shouldAskDolphin } from "./_dolphin.js";

const env = { DOLPHIN_ASSIST_TOKEN: "assist-secret", DEVICE_USER_ID: "owner" };
const messages = [{ role: "user", content: "What's due Friday?", imageUrls: [] }];
const reply = (body, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

test("only the owner's text messages go to Dolphin", () => {
  assert.equal(shouldAskDolphin({ uid: "owner", messages }, env), true);
  assert.equal(shouldAskDolphin({ uid: "someone", messages }, env), false);
  assert.equal(shouldAskDolphin({ uid: undefined, messages }, { DOLPHIN_ASSIST_TOKEN: "x" }), false);
  assert.equal(shouldAskDolphin({ uid: "owner", messages }, { DEVICE_USER_ID: "owner" }), false);
  assert.equal(shouldAskDolphin({ uid: "owner", messages, imageUrls: ["data:image/png;base64,AA"] }, env), false);
  assert.equal(shouldAskDolphin({ uid: "owner", messages: [{ role: "user", content: "this", imageUrls: ["u"] }] }, env), false);
  assert.equal(shouldAskDolphin({ uid: "owner", messages: [] }, env), false);
  assert.equal(shouldAskDolphin({ uid: "owner", messages: undefined }, env), false);
});

test("sends text and the token, and returns the answer", async () => {
  let seen;
  const answer = { reply: "Two things.", actions: [] };
  const fetchImpl = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify(answer)); };
  const history = [{ role: "user", content: "", imageUrls: ["data:secret"] }, { role: "assistant", content: "A schedule." }, ...messages];
  assert.deepEqual(await askDolphin({ messages: history, tasks: [], categories: [] }, { env, fetchImpl }), answer);
  assert.equal(seen.url, "https://dolphin3.dev/api/assist");
  assert.equal(seen.init.headers.Authorization, "Bearer assist-secret");
  assert.match(seen.body.messages[0].content, /attached an image/);
  assert.equal(seen.init.body.includes("data:secret"), false);
});

test("an error, a bad answer or a timeout is null", async () => {
  const quiet = console.error;
  console.error = () => {};
  const ask = (fetchImpl, more) => askDolphin({ messages, tasks: [], categories: [] }, { env, fetchImpl, ...more });
  assert.equal(await ask(reply({ error: "x" }, 502)), null);
  assert.equal(await ask(reply("<html>")), null);
  assert.equal(await ask(reply({ reply: "hi" })), null);
  assert.equal(await ask(async () => { throw new Error("offline"); }), null);
  // The timer behind AbortSignal.timeout doesn't keep Node running by itself.
  const keep = setInterval(() => {}, 1000);
  assert.equal(await ask((u, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))), { timeoutMs: 20 }), null);
  clearInterval(keep);
  console.error = quiet;
});

test("the other text features: Dolphin for the owner's text, Claude for the rest", async () => {
  const quiet = console.error;
  console.error = () => {};
  const sent = [];
  const dolphin = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ text: "<p>tidy</p>" })); };
  const claude = async (ask) => { assert.equal("uid" in ask, false); return "claude"; };
  const run = (ask, fetchImpl = dolphin, e = env) => callAI(ask, { env: e, fetchImpl, claude });

  assert.equal(await run({ uid: "owner", system: "S", user: "U", maxTokens: 6000 }), "<p>tidy</p>");
  assert.equal(await run({ uid: "owner", content: [{ type: "text", text: "from a file" }], json: true }), "<p>tidy</p>");
  assert.equal(sent[0].url, "https://dolphin3.dev/api/complete");
  assert.deepEqual(sent[0].body, { system: "S", user: "U", json: false, maxTokens: 6000 });
  assert.deepEqual(sent[1].body, { system: "", user: "from a file", json: true });

  assert.equal(await run({ uid: "someone", user: "U" }), "claude");
  assert.equal(await run({ uid: null, user: "U" }), "claude");
  assert.equal(await run({ uid: "owner", user: "U" }, dolphin, {}), "claude");
  assert.equal(await run({ uid: "owner", content: [{ type: "image" }, { type: "text", text: "read this" }] }), "claude");
  assert.equal(sent.length, 2);
  assert.equal(await run({ uid: "owner", user: "U" }, reply({ error: "x" }, 502)), "claude");
  assert.equal(await run({ uid: "owner", user: "U" }, reply({ text: "" })), "claude");
  console.error = quiet;
});
