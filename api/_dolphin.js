// Signal's AI, answered by Dolphin (dolphin3.dev), the owner's own AI app:
//   askDolphin   the chat, with what Dolphin remembers about the owner
//   callAI       the other text features (documents, whiteboards, imports): the same
//                call as callLLM plus the uid, and no memories
// For the owner's account only: anyone else, and anything with an image or a file,
// goes to Claude, and so does whatever Dolphin could not answer in time. Server to
// server; the token never reaches the browser.
//
//   DOLPHIN_ASSIST_TOKEN  the same value as ASSIST_TOKEN in Dolphin
//   DEVICE_USER_ID        the owner's uid (the one ingest.js uses)
//   DOLPHIN_URL           optional, defaults to https://dolphin3.dev
//
// Not DOLPHIN_TOKEN: that one lets Dolphin into the calendar, this one lets Signal
// into Dolphin.

import { callLLM } from "./_llm.js";

// The page gives up at 55s, so this leaves Claude about 25s.
export const DOLPHIN_TIMEOUT_MS = 28000;
// A whole whiteboard takes longer to write than a chat reply.
export const DOLPHIN_TEXT_TIMEOUT_MS = 37000;

const isOwner = (uid, env) => !!env.DOLPHIN_ASSIST_TOKEN && !!env.DEVICE_USER_ID && uid === env.DEVICE_USER_ID;

async function post(path, body, { env, fetchImpl, timeoutMs }) {
  const base = (env.DOLPHIN_URL || "https://dolphin3.dev").replace(/\/+$/, "");
  const res = await fetchImpl(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.DOLPHIN_ASSIST_TOKEN}` },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

const lastMessage = (messages) => (Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null);

export function shouldAskDolphin({ uid, messages, imageUrls }, env = process.env) {
  if (!isOwner(uid, env)) return false;
  const last = lastMessage(messages);
  if (!last || last.role === "assistant" || !String(last.content || "").trim()) return false;
  return !imageUrls?.length && !last.imageUrls?.length;
}

// Dolphin reads text only. An earlier picture is mentioned, so it isn't confused by
// an answer about something it never saw.
const asText = (m) => ({
  role: m.role === "assistant" ? "assistant" : "user",
  content: [m.imageUrls?.length ? "(The user attached an image here, which you can't see.)" : "", String(m.content || "")].filter(Boolean).join("\n"),
});

// { reply, actions, project? }, or null when Dolphin can't answer: ask Claude then.
export async function askDolphin({ messages, tasks, categories }, { env = process.env, fetchImpl = fetch, timeoutMs = DOLPHIN_TIMEOUT_MS } = {}) {
  try {
    const data = await post("/api/assist", { messages: messages.map(asText), tasks, categories }, { env, fetchImpl, timeoutMs });
    if (typeof data?.reply !== "string" || !data.reply || !Array.isArray(data.actions)) throw new Error("not an answer");
    return data;
  } catch (err) {
    console.error("Dolphin didn't answer, asking Claude:", err.message);
    return null;
  }
}

// The question as plain text, or "" when part of it is an image or a document.
function plainText({ user, content }) {
  if (!Array.isArray(content)) return String(user ?? "");
  return content.every((b) => b?.type === "text") ? content.map((b) => b.text).join("\n\n") : "";
}

// callLLM for one signed-in person. `system`, `user` or `content`, `json`, `maxTokens`
// and `effort` are callLLM's own; the answer is text, as from callLLM.
export async function callAI({ uid, ...ask }, { env = process.env, fetchImpl = fetch, timeoutMs = DOLPHIN_TEXT_TIMEOUT_MS, claude = callLLM } = {}) {
  const user = plainText(ask);
  if (isOwner(uid, env) && user.trim()) {
    try {
      const data = await post("/api/complete", { system: ask.system || "", user, json: !!ask.json, maxTokens: ask.maxTokens }, { env, fetchImpl, timeoutMs });
      if (typeof data?.text !== "string" || !data.text.trim()) throw new Error("not an answer");
      return data.text;
    } catch (err) {
      console.error("Dolphin didn't answer, asking Claude:", err.message);
    }
  }
  return claude(ask);
}
