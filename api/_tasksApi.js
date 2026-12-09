// Calendar items for a connected app (Dolphin's bots), behind its own token,
// DOLPHIN_TOKEN, which opens this and nothing else on the machine route.
// Everything is scoped to DEVICE_USER_ID: a caller can only ever read or
// change that one owner's tasks.
//
//   GET  /api/ingest?job=tasks&ping=1     -> { ok: true }   (no database read)
//   GET  /api/ingest?job=tasks&ping=1&categories=1  -> { ok, categories }  (reads only the categories)
//   GET  /api/ingest?job=tasks&from=YYYY-MM-DD&to=YYYY-MM-DD&status=open|all&undated=1
//        -> { tasks: [...], categories: [...], total, more }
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

// The owner's categories as a caller sees them: { key, label }.
export const categoryList = (cats = []) => cats.filter((c) => c && c.key).map((c) => ({ key: c.key, label: c.label || c.key }));

// Which of the owner's categories a caller means. A caller (a small model)
// will name one the way a person does, "UH" or "travel", not by its stored key
// ("uh_1775714003126"), so a name is matched as well as a key, ignoring case,
// and a key's own name without the number the app adds to make it unique.
export function findCategory(input, categories = []) {
  const want = text(input, 60).toLowerCase();
  if (!want) return null;
  const bare = (k) => String(k).toLowerCase().replace(/_\d+$/, "");
  const by = (f) => categories.find((c) => f(c));
  return (
    by((c) => c.key === text(input, 60)) ||
    by((c) => String(c.key).toLowerCase() === want) ||
    by((c) => String(c.label || "").trim().toLowerCase() === want) ||
    by((c) => bare(c.key) === want) ||
    null
  );
}
const categoryNames = (categories) => categories.map((c) => c.label || c.key).join(", ");

// What a caller is shown of a task: its own fields only, never userId or tokens.
// `categories` adds the category's name, so it can be shown to a person.
export function taskOut(id, t = {}, categories = []) {
  const cat = categories.find((c) => c.key === t.category);
  return {
    id,
    title: t.title || "",
    ...(t.description ? { description: t.description } : {}),
    due_date: t.due_date || null,
    ...(t.end_date && t.end_date !== t.due_date ? { end_date: t.end_date } : {}),
    status: statusOut(t.status),
    priority: PRIORITIES.includes(t.priority) ? t.priority : "medium",
    category: t.category || "work",
    ...(cat ? { category_name: cat.label || cat.key } : {}),
    ...(t.source ? { source: t.source } : {}),
  };
}

// The fields a caller may set. Returns { data } or { error }. `partial` is an
// update: only the fields that were sent are checked and returned.
export function cleanTask(input, { partial = false, categories = [] } = {}) {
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
  // A last day, for something that runs over several days.
  if ("end_date" in src) {
    if (src.end_date === null || src.end_date === "") data.end_date = null;
    else if (!isDate(src.end_date)) return { error: `"${text(src.end_date, 30)}" is not a date. Use YYYY-MM-DD.` };
    else data.end_date = src.end_date;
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
    if (categories.length) {
      // Only one of the owner's: a made-up key would hide the item in the app.
      const found = findCategory(src.category, categories);
      if (!found) return { error: `There is no category "${text(src.category, 60)}". Use one of: ${categoryNames(categories)}.` };
      data.category = found.key;
    } else data.category = text(src.category, 60);
  } else if (!partial) {
    // A new item has to be put somewhere on purpose. Left to a default it
    // lands in whichever category happens to be first, which is usually wrong.
    if (categories.length) return { error: `Choose a category for it, the one it belongs in: ${categoryNames(categories)}.` };
    data.category = "work";
  }
  if (partial && !Object.keys(data).length) return { error: "Nothing to change was given." };
  return { data };
}

// The last day has to follow the first; the same day is just one day. Returns
// an error, or null with `task.end_date` tidied in place.
export function spanProblem(task) {
  if (!task.end_date) return null;
  if (!task.due_date) return "An end date needs a start date (due_date) too.";
  if (task.end_date < task.due_date) return `The end date ${task.end_date} is before the start ${task.due_date}.`;
  if (task.end_date === task.due_date) task.end_date = null;
  return null;
}

// Which of the owner's tasks a list call matches, oldest date first; undated
// last. All of them: the caller cuts the list (see listTasks). In a date range,
// items with no day are left out unless `undated` asks for them too.
export function pickTasks(docs, { from = "", to = "", status = "open", undated = false } = {}) {
  const lo = isDate(from) ? from : "";
  const hi = isDate(to) ? to : "";
  return docs
    .filter((t) => (status === "all" ? true : statusOut(t.status) !== "done"))
    .filter((t) => {
      if (!lo && !hi) return true;
      if (!t.due_date) return !!undated;
      // Anything on the calendar during the range, including a span that started before it.
      const last = t.end_date && t.end_date > t.due_date ? t.end_date : t.due_date;
      return (!lo || last >= lo) && (!hi || t.due_date <= hi);
    })
    .sort((a, b) => String(a.due_date || "9999").localeCompare(String(b.due_date || "9999")) || String(a.title).localeCompare(String(b.title)));
}

async function ownerDocs(db, uid, name) {
  const snap = await db.collection(name).where("userId", "==", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// GET ?job=tasks
export async function listTasks(db, uid, query = {}) {
  const [tasks, cats] = await Promise.all([ownerDocs(db, uid, "tasks"), ownerDocs(db, uid, "categories")]);
  const picked = pickTasks(tasks, { from: query.from, to: query.to, status: query.status === "all" ? "all" : "open", undated: !!query.undated });
  // Cut to a size a caller can take in, and say so: `more` means the list is
  // not all of it, and a narrower range is the way to see the rest.
  const categories = categoryList(cats);
  return {
    tasks: picked.slice(0, MAX_LIST).map((t) => taskOut(t.id, t, categories)),
    categories,
    total: picked.length,
    more: picked.length > MAX_LIST,
  };
}

// POST ?job=tasks  { add, update }
export async function writeTasks(db, uid, body = {}, { now = new Date().toISOString() } = {}) {
  const add = Array.isArray(body.add) ? body.add : [];
  const update = Array.isArray(body.update) ? body.update : [];
  if (!add.length && !update.length) return { status: 400, error: "Send add and/or update." };
  if (add.length > MAX_BATCH || update.length > MAX_BATCH) return { status: 400, error: `At most ${MAX_BATCH} items of each kind in one call.` };

  const [existing, cats] = await Promise.all([ownerDocs(db, uid, "tasks"), ownerDocs(db, uid, "categories")]);
  const categories = categoryList(cats);
  // The owner's email, as the app stamps it on what they create themselves.
  const email = (existing.find((t) => t.created_by) || {}).created_by || null;
  const mine = new Map(existing.map((t) => [t.id, t]));

  const added = [];
  const updated = [];
  const errors = [];
  for (const [i, item] of add.entries()) {
    const { data, error: bad } = cleanTask(item, { categories });
    const error = bad || spanProblem(data);
    if (error) { errors.push({ add: i, error }); continue; }
    // The same title on the same day already there: say so rather than double it.
    const twin = existing.find((t) => (t.title || "").trim().toLowerCase() === data.title.toLowerCase() && (t.due_date || null) === (data.due_date || null) && statusOut(t.status) !== "done");
    if (twin) { errors.push({ add: i, error: `"${data.title}" is already on the calendar${data.due_date ? ` for ${data.due_date}` : ""} (id ${twin.id}).`, id: twin.id }); continue; }
    if (data.end_date === null) delete data.end_date;
    const doc = { ...data, userId: uid, created_by: email, source: "dolphin", created_date: now, updated_date: now };
    const ref = await db.collection("tasks").add(doc);
    existing.push({ id: ref.id, ...doc });
    added.push(taskOut(ref.id, doc, categories));
  }
  for (const [i, item] of update.entries()) {
    const id = String(item?.id || "");
    const cur = mine.get(id);
    // Not found and not yours look the same on purpose.
    if (!cur) { errors.push({ update: i, error: `There is no calendar item with id "${id.slice(0, 40)}".` }); continue; }
    const { id: _drop, ...fields } = item;
    const { data, error: bad } = cleanTask(fields, { partial: true, categories });
    // Checked on the item as it will be: a moved start can pass an old end.
    const after = bad ? null : { due_date: cur.due_date || null, end_date: cur.end_date || null, ...data };
    const error = bad || spanProblem(after);
    if (error) { errors.push({ update: i, error, id }); continue; }
    if ("end_date" in data || "due_date" in data) data.end_date = after.end_date || null;
    const patch = { ...data, updated_date: now };
    if (data.status === "done" && statusOut(cur.status) !== "done") patch.completed_date = now;
    if (data.status && data.status !== "done") patch.completed_date = null;
    await db.collection("tasks").doc(id).set(patch, { merge: true });
    mine.set(id, { ...cur, ...patch });
    updated.push(taskOut(id, { ...cur, ...patch }, categories));
  }
  return { added, updated, errors, categories };
}

// The whole job, as { status, body }: ping, list, or write.
export async function handleTasks(db, uid, req) {
  const query = req.query || {};
  // "Are you there?" from the connected app, asked every few minutes: answered
  // without reading anything, so it costs the database nothing.
  // With categories=1 it also says which categories there are (a handful of
  // reads, never the tasks), so a bot can be told what to file things under.
  if (req.method === "GET" && query.ping) {
    if (!query.categories) return { status: 200, body: { ok: true } };
    return { status: 200, body: { ok: true, categories: categoryList(await ownerDocs(db, uid, "categories")) } };
  }
  if (req.method === "GET") return { status: 200, body: await listTasks(db, uid, query) };
  if (req.method !== "POST") return { status: 405, body: { error: "Method not allowed" } };
  const out = await writeTasks(db, uid, req.body || {});
  if (out.error) return { status: out.status || 400, body: { error: out.error } };
  return { status: 200, body: out };
}
