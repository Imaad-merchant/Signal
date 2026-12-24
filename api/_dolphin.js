// Signal's chat, answered by Dolphin (dolphin3.dev), the owner's own AI app, which
// knows them from its memories. For the owner's account only: anyone else, and any
// message with an image, goes to Claude, and so does a message Dolphin could not
// answer in time. Server to server; the token never reaches the browser.
//
//   DOLPHIN_ASSIST_TOKEN  the same value as ASSIST_TOKEN in Dolphin
//   DEVICE_USER_ID        the owner's uid (the one ingest.js uses)
//   DOLPHIN_URL           optional, defaults to https://dolphin3.dev
//
// Not DOLPHIN_TOKEN: that one lets Dolphin into the calendar, this one lets Signal
// into Dolphin.

// The page gives up at 55s, so this leaves Claude about 25s.
export const DOLPHIN_TIMEOUT_MS = 28000;

const lastMessage = (messages) => (Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null);

export function shouldAskDolphin({ uid, messages, imageUrls }, env = process.env) {
  if (!env.DOLPHIN_ASSIST_TOKEN || !env.DEVICE_USER_ID || uid !== env.DEVICE_USER_ID) return false;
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
    const base = (env.DOLPHIN_URL || "https://dolphin3.dev").replace(/\/+$/, "");
    const res = await fetchImpl(`${base}/api/assist`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.DOLPHIN_ASSIST_TOKEN}` },
      body: JSON.stringify({ messages: messages.map(asText), tasks, categories }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (typeof data?.reply !== "string" || !data.reply || !Array.isArray(data.actions)) throw new Error("not an answer");
    return data;
  } catch (err) {
    console.error("Dolphin didn't answer, asking Claude:", err.message);
    return null;
  }
}
