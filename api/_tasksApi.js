// Calendar items for a connected app (Dolphin's bots), behind the same device
// token as the local worker. Everything is scoped to DEVICE_USER_ID: a caller
// can only ever read or change that one owner's tasks.
//
//   GET  /api/ingest?job=tasks&from=YYYY-MM-DD&to=YYYY-MM-DD&status=open|all
//        -> { tasks: [...], categories: [...] }
//   POST /api/ingest?job=tasks   { add: [...], update: [...] }
//        -> { added: [...], updated: [...], errors: [...] }
//
// Add and change only. Nothing here deletes: an item the owner no longer wants
// is marked done, or removed by them in the app.
//
// The shaping and checking is pure (no database) so it can be tested alone;
// listTasks / writeTasks do the reads and writes.

export const MAX_BATCH = 25;
export const MAX_LIST = 200;
const STATUSES = ["todo", "in_progress", "done"];
const PRIORITIES = ["low", "medium", "high"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const block = (v, max) => String(v ?? "").trim().slice(0, max);

// A real calendar date, not just the right shape ("2026-02-31" is refused).
export function isDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Google-mirrored items are stored as "not_started"; to a caller that is "todo".
export const statusOut = (s) => (STATUSES.includes(s) ? s : "todo");

// What a caller is shown of a task: its own fields only, never userId or tokens.
export function taskOut(id, t = {}) {
  return {
    id,
    title: t.title || "",
    ...(t.description ? { description: t.description } : {}),
    due_date: t.due_date || null,
    status: statusOut(t.status),
    priority: PRIORITIES.includes(t.priority) ? t.priority : "medium",
    category: t.category || "work",
    ...(t.source ? { source: t.source } : {}),
  };
}

// The fields a caller may set. Returns { data } or { error }. `partial` is an
// update: only the fields that were sent are checked and returned.
export function cleanTask(input, { partial = false, categoryKeys = [] } = {}) {
  const src = input && typeof input === "object" ? input : {};
  const data = {};
  if (!partial || "title" in src) {
    const title = text(src.title, 200);
    if (!title) return { error: "A title is needed." };
    data.title = title;
  }
  if ("description" in src) data.description = block(src.description, 2000);
  if ("due_date" in src) {
    if (src.due_date === null || src.due_date === "") data.due_date = null;
    else if (!isDate(src.due_date)) return { error: `"${text(src.due_date, 30)}" is not a date. Use YYYY-MM-DD.` };
    else data.due_date = src.due_date;
  }
  if ("status" in src) {
    if (!STATUSES.includes(src.status)) return { error: `Status must be one of: ${STATUSES.join(", ")}.` };
    data.status = src.status;
  } else if (!partial) data.status = "todo";
  if ("priority" in src) {
    if (!PRIORITIES.includes(src.priority)) return { error: `Priority must be one of: ${PRIORITIES.join(", ")}.` };
    data.priority = src.priority;
  } else if (!partial) data.priority = "medium";
  if ("category" in src && src.category) {
    const key = text(src.category, 60);
    // With categories set up, only one of them: a made-up key would hide the item in the app.
    if (categoryKeys.length && !categoryKeys.includes(key)) {
      return { error: `There is no category "${key}". Use one of: ${categoryKeys.join(", ")}.` };
    }
    data.category = key;
  } else if (!partial) data.category = categoryKeys.includes("work") || !categoryKeys.length ? "work" : categoryKeys[0];
  if (partial && !Object.keys(data).length) return { error: "Nothing to change was given." };
  return { data };
}

// Which of the owner's tasks a list call returns, oldest date first; undated last.
export function pickTasks(docs, { from = "", to = "", status = "open" } = {}) {
  const lo = isDate(from) ? from : "";
  const hi = isDate(to) ? to : "";
  return docs
    .filter((t) => (status === "all" ? true : statusOut(t.status) !== "done"))
    .filter((t) => {
      if (!lo && !hi) return true;
      if (!t.due_date) return false;
      return (!lo || t.due_date >= lo) && (!hi || t.due_date <= hi);
    })
    .sort((a, b) => String(a.due_date || "9999").localeCompare(String(b.due_date || "9999")) || String(a.title).localeCompare(String(b.title)))
    .slice(0, MAX_LIST);
}

async function ownerDocs(db, uid, name) {
  const snap = await db.collection(name).where("userId", "==", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// GET ?job=tasks
export async function listTasks(db, uid, query = {}) {
  const [tasks, cats] = await Promise.all([ownerDocs(db, uid, "tasks"), ownerDocs(db, uid, "categories")]);
  const picked = pickTasks(tasks, { from: query.from, to: query.to, status: query.status === "all" ? "all" : "open" });
  return {
    tasks: picked.map((t) => taskOut(t.id, t)),
    categories: cats.filter((c) => c.key).map((c) => ({ key: c.key, label: c.label || c.key })),
    total: picked.length,
  };
}

// POST ?job=tasks  { add, update }
export async function writeTasks(db, uid, body = {}, { now = new Date().toISOString() } = {}) {
  const add = Array.isArray(body.add) ? body.add : [];
  const update = Array.isArray(body.update) ? body.update : [];
  if (!add.length && !update.length) return { status: 400, error: "Send add and/or update." };
  if (add.length > MAX_BATCH || update.length > MAX_BATCH) return { status: 400, error: `At most ${MAX_BATCH} items of each kind in one call.` };

  const [existing, cats] = await Promise.all([ownerDocs(db, uid, "tasks"), ownerDocs(db, uid, "categories")]);
  const categoryKeys = cats.map((c) => c.key).filter(Boolean);
  // The owner's email, as the app stamps it on what they create themselves.
  const email = (existing.find((t) => t.created_by) || {}).created_by || null;
  const mine = new Map(existing.map((t) => [t.id, t]));

  const added = [];
  const updated = [];
  const errors = [];
  for (const [i, item] of add.entries()) {
    const { data, error } = cleanTask(item, { categoryKeys });
    if (error) { errors.push({ add: i, error }); continue; }
    // The same title on the same day already there: say so rather than double it.
    const twin = existing.find((t) => (t.title || "").trim().toLowerCase() === data.title.toLowerCase() && (t.due_date || null) === (data.due_date || null) && statusOut(t.status) !== "done");
    if (twin) { errors.push({ add: i, error: `"${data.title}" is already on the calendar${data.due_date ? ` for ${data.due_date}` : ""} (id ${twin.id}).`, id: twin.id }); continue; }
    const doc = { ...data, userId: uid, created_by: email, source: "dolphin", created_date: now, updated_date: now };
    const ref = await db.collection("tasks").add(doc);
    existing.push({ id: ref.id, ...doc });
    added.push(taskOut(ref.id, doc));
  }
  for (const [i, item] of update.entries()) {
    const id = String(item?.id || "");
    const cur = mine.get(id);
    // Not found and not yours look the same on purpose.
    if (!cur) { errors.push({ update: i, error: `There is no calendar item with id "${id.slice(0, 40)}".` }); continue; }
    const { id: _drop, ...fields } = item;
    const { data, error } = cleanTask(fields, { partial: true, categoryKeys });
    if (error) { errors.push({ update: i, error, id }); continue; }
    const patch = { ...data, updated_date: now };
    if (data.status === "done" && statusOut(cur.status) !== "done") patch.completed_date = now;
    if (data.status && data.status !== "done") patch.completed_date = null;
    await db.collection("tasks").doc(id).set(patch, { merge: true });
    updated.push(taskOut(id, { ...cur, ...patch }));
  }
  return { added, updated, errors };
}
