// node --test api/_tasksApi.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cleanTask, findCategory, handleTasks, isDate, listTasks, pickTasks, taskOut, writeTasks, MAX_BATCH, MAX_LIST } from "./_tasksApi.js";

// A stand-in for the Admin Firestore: collections of docs, with the three
// calls the module makes (where().get(), add(), doc().set()).
function fakeDb(seed) {
  const cols = new Map(Object.entries(seed).map(([k, v]) => [k, new Map(v.map((d) => [d.id, { ...d }]))]));
  let n = 0;
  const col = (name) => {
    if (!cols.has(name)) cols.set(name, new Map());
    const m = cols.get(name);
    return {
      where: (field, _op, value) => ({
        get: async () => ({ docs: [...m.values()].filter((d) => d[field] === value).map((d) => ({ id: d.id, data: () => { const { id: _i, ...rest } = d; return rest; } })) }),
      }),
      add: async (data) => { const id = `new${++n}`; m.set(id, { id, ...data }); return { id }; },
      doc: (id) => ({ set: async (patch) => { m.set(id, { ...(m.get(id) || { id }), ...patch }); } }),
    };
  };
  return { collection: col, raw: (name) => [...(cols.get(name) || new Map()).values()] };
}

const ME = "uid-me";
const seed = () => ({
  tasks: [
    { id: "t1", userId: ME, created_by: "me@example.test", title: "Econ midterm", due_date: "2026-12-10", status: "todo", category: "school" },
    { id: "t2", userId: ME, title: "Old thing", due_date: "2026-11-01", status: "done", category: "work" },
    { id: "t3", userId: ME, title: "From Google", due_date: "2026-12-12", status: "not_started", category: "work", source: "gcal", gcal_id: "g1" },
    { id: "t4", userId: ME, title: "No date yet", status: "todo", category: "work" },
    { id: "x1", userId: "someone-else", title: "Not mine", due_date: "2026-12-10", status: "todo", category: "work" },
  ],
  categories: [
    { id: "c1", userId: ME, key: "work", label: "Work" },
    { id: "c2", userId: ME, key: "school", label: "School" },
    { id: "c9", userId: "someone-else", key: "theirs", label: "Theirs" },
  ],
});

test("a date has to be a real day", () => {
  assert.equal(isDate("2026-12-10"), true);
  assert.equal(isDate("2026-02-31"), false);
  assert.equal(isDate("12/10/2026"), false);
  assert.equal(isDate(20261210), false);
});

test("a caller is shown a task's own fields and nothing about who owns it", () => {
  const out = taskOut("t3", seed().tasks[2]);
  assert.deepEqual(out, { id: "t3", title: "From Google", due_date: "2026-12-12", status: "todo", priority: "medium", category: "work", source: "gcal" });
  assert.equal("userId" in out, false);
  assert.equal("gcal_id" in out, false);
});

test("a new item needs a title and a category, and gets sensible defaults", () => {
  const cats = [{ key: "work", label: "Work" }, { key: "school", label: "School" }];
  assert.deepEqual(cleanTask({ title: "  Call   the firm ", category: "work" }, { categories: cats }), { data: { title: "Call the firm", status: "todo", priority: "medium", category: "work" } });
  // Not left to land in whichever category is first.
  assert.match(cleanTask({ title: "x" }, { categories: cats }).error, /Choose a category.*Work, School/);
  // With no categories set up at all, it goes under "work", as before.
  assert.equal(cleanTask({ title: "x" }).data.category, "work");
  assert.match(cleanTask({}).error, /title/);
  assert.match(cleanTask({ title: "x", due_date: "tomorrow" }).error, /not a date/);
  assert.match(cleanTask({ title: "x", status: "finished" }).error, /Status must be/);
  assert.match(cleanTask({ title: "x", priority: "urgent" }).error, /Priority must be/);
  // A category that does not exist would hide the item in the app.
  assert.match(cleanTask({ title: "x", category: "gym" }, { categories: [{ key: "work", label: "Work" }, { key: "school", label: "School" }] }).error, /no category "gym".*Work, School/);
  // Fields a caller may not set are dropped, not stored.
  const { data } = cleanTask({ title: "x", userId: "someone-else", gcal_id: "g", source: "evil" });
  assert.deepEqual(Object.keys(data).sort(), ["category", "priority", "status", "title"]);
});

test("a change carries only what was sent, and something has to be sent", () => {
  assert.deepEqual(cleanTask({ due_date: "2026-12-15" }, { partial: true }), { data: { due_date: "2026-12-15" } });
  assert.deepEqual(cleanTask({ due_date: null }, { partial: true }), { data: { due_date: null } });
  assert.match(cleanTask({}, { partial: true }).error, /Nothing to change/);
  assert.match(cleanTask({ title: "  " }, { partial: true }).error, /title/);
});

test("listing: open items by default, in a date range, oldest first, undated last", () => {
  const mine = seed().tasks.filter((t) => t.userId === ME);
  assert.deepEqual(pickTasks(mine).map((t) => t.id), ["t1", "t3", "t4"]);
  assert.deepEqual(pickTasks(mine, { status: "all" }).map((t) => t.id), ["t2", "t1", "t3", "t4"]);
  assert.deepEqual(pickTasks(mine, { from: "2026-12-11", to: "2026-12-31" }).map((t) => t.id), ["t3"]);
  // A range that is not a date is ignored, not guessed at.
  assert.deepEqual(pickTasks(mine, { from: "next week" }).map((t) => t.id), ["t1", "t3", "t4"]);
});

test("in a range, items with no day are left out unless asked for", () => {
  const mine = seed().tasks.filter((t) => t.userId === ME);
  const range = { from: "2026-12-01", to: "2026-12-31" };
  assert.deepEqual(pickTasks(mine, range).map((t) => t.id), ["t1", "t3"]);
  assert.deepEqual(pickTasks(mine, { ...range, undated: true }).map((t) => t.id), ["t1", "t3", "t4"]);
});

test("a long list is cut, and says it was", async () => {
  const many = Array.from({ length: MAX_LIST + 5 }, (_, i) => ({ id: `m${i}`, userId: ME, title: `Item ${String(i).padStart(3, "0")}`, due_date: "2026-12-10", status: "not_started" }));
  const cut = await listTasks(fakeDb({ tasks: many, categories: [] }), ME, {});
  assert.equal(cut.tasks.length, MAX_LIST);
  assert.equal(cut.total, MAX_LIST + 5);
  assert.equal(cut.more, true);
  const whole = await listTasks(fakeDb(seed()), ME, {});
  assert.equal(whole.more, false);
  assert.equal(whole.total, 3);
});

test("a category is found the way a person names it", () => {
  const cats = [
    { key: "uh_1775714003126", label: "UH" },
    { key: "travel_1779852221193", label: "Travel" },
    { key: "home", label: "Home" },
    { key: "fa", label: "FA" },
  ];
  assert.equal(findCategory("uh_1775714003126", cats).key, "uh_1775714003126");
  assert.equal(findCategory("UH", cats).key, "uh_1775714003126");
  assert.equal(findCategory("uh", cats).key, "uh_1775714003126");
  assert.equal(findCategory("  travel ", cats).key, "travel_1779852221193");
  assert.equal(findCategory("HOME", cats).key, "home");
  assert.equal(findCategory("school", cats), null);
  assert.equal(findCategory("", cats), null);
  // Through a write: stored under the real key, shown with its name.
  assert.deepEqual(cleanTask({ title: "Exam", category: "uh" }, { categories: cats }).data.category, "uh_1775714003126");
});

test("a ping can say which categories there are, reading nothing else", async () => {
  const reads = [];
  const db = { collection(name) { reads.push(name); return fakeDb(seed()).collection(name); } };
  const out = await handleTasks(db, ME, { method: "GET", query: { job: "tasks", ping: "1", categories: "1" } });
  assert.deepEqual(out, { status: 200, body: { ok: true, categories: [{ key: "work", label: "Work" }, { key: "school", label: "School" }] } });
  assert.deepEqual(reads, ["categories"]);
});

test("a list call returns only the owner's items and categories", async () => {
  const out = await listTasks(fakeDb(seed()), ME, {});
  assert.deepEqual(out.tasks.map((t) => t.id), ["t1", "t3", "t4"]);
  assert.deepEqual(out.categories, [{ key: "work", label: "Work" }, { key: "school", label: "School" }]);
  assert.equal(JSON.stringify(out).includes("someone-else"), false);
  assert.equal(JSON.stringify(out).includes("Not mine"), false);
});

test("adding writes the item as the owner's, marked as from Dolphin", async () => {
  const db = fakeDb(seed());
  const out = await writeTasks(db, ME, { add: [{ title: "Acme info session", due_date: "2026-12-14", category: "school", priority: "high" }] }, { now: "2026-12-08T20:00:00.000Z" });
  assert.equal(out.errors.length, 0);
  assert.deepEqual(out.added, [{ id: "new1", title: "Acme info session", due_date: "2026-12-14", status: "todo", priority: "high", category: "school", category_name: "School", source: "dolphin" }]);
  const stored = db.raw("tasks").find((t) => t.id === "new1");
  assert.equal(stored.userId, ME);
  assert.equal(stored.created_by, "me@example.test");
  assert.equal(stored.source, "dolphin");
  assert.equal(stored.created_date, "2026-12-08T20:00:00.000Z");
});

test("adding the same thing on the same day twice is refused, with the id of the one already there", async () => {
  const db = fakeDb(seed());
  const out = await writeTasks(db, ME, { add: [{ title: "econ MIDTERM", due_date: "2026-12-10", category: "school" }, { title: "Econ midterm", due_date: "2026-12-11", category: "School" }] });
  assert.equal(out.added.length, 1);
  assert.equal(out.added[0].due_date, "2026-12-11");
  assert.deepEqual(out.errors.map((e) => [e.add, e.id]), [[0, "t1"]]);
  assert.match(out.errors[0].error, /already on the calendar for 2026-12-10/);
});

test("changing: only the owner's items, only the fields sent; done stamps the date", async () => {
  const db = fakeDb(seed());
  const out = await writeTasks(db, ME, {
    update: [
      { id: "t1", due_date: "2026-12-11" },
      { id: "t3", status: "done" },
      { id: "x1", title: "Hijacked" },
      { id: "nope", title: "x" },
      { id: "t4", status: "finished" },
    ],
  }, { now: "2026-12-08T20:00:00.000Z" });
  assert.deepEqual(out.updated.map((t) => [t.id, t.due_date, t.status]), [["t1", "2026-12-11", "todo"], ["t3", "2026-12-12", "done"]]);
  assert.equal(db.raw("tasks").find((t) => t.id === "t3").completed_date, "2026-12-08T20:00:00.000Z");
  // Someone else's item reads exactly like one that does not exist, and is untouched.
  assert.match(out.errors.find((e) => e.update === 2).error, /no calendar item with id "x1"/);
  assert.equal(db.raw("tasks").find((t) => t.id === "x1").title, "Not mine");
  assert.match(out.errors.find((e) => e.update === 3).error, /no calendar item/);
  assert.match(out.errors.find((e) => e.update === 4).error, /Status must be/);
  // Nothing can be re-assigned to another owner.
  await writeTasks(db, ME, { update: [{ id: "t1", userId: "someone-else", title: "Still mine" }] });
  assert.equal(db.raw("tasks").find((t) => t.id === "t1").userId, ME);
});

test("something over several days: the end follows the start, and a range catches it part-way", async () => {
  const db = fakeDb(seed());
  const out = await writeTasks(db, ME, { add: [
    { title: "Recruiting trip", due_date: "2026-12-18", end_date: "2026-12-20", category: "work" },
    { title: "Backwards", due_date: "2026-12-18", end_date: "2026-12-17", category: "work" },
    { title: "One day", due_date: "2026-12-22", end_date: "2026-12-22", category: "work" },
    { title: "No start", end_date: "2026-12-22", category: "work" },
  ] });
  assert.deepEqual(out.added.map((t) => [t.title, t.end_date]), [["Recruiting trip", "2026-12-20"], ["One day", undefined]]);
  assert.equal("end_date" in db.raw("tasks").find((t) => t.title === "One day"), false);
  assert.match(out.errors.find((e) => e.add === 1).error, /before the start/);
  assert.match(out.errors.find((e) => e.add === 3).error, /needs a start date/);
  const trip = out.added[0].id;
  // In a range that starts in the middle of it.
  assert.deepEqual((await listTasks(db, ME, { from: "2026-12-19", to: "2026-12-19" })).tasks.map((t) => t.title), ["Recruiting trip"]);
  // Moving the start past the old end is refused; moving both is fine; clearing the end works.
  assert.match((await writeTasks(db, ME, { update: [{ id: trip, due_date: "2026-12-21" }] })).errors[0].error, /before the start/);
  assert.equal((await writeTasks(db, ME, { update: [{ id: trip, due_date: "2026-12-21", end_date: "2026-12-23" }] })).updated[0].end_date, "2026-12-23");
  assert.equal((await writeTasks(db, ME, { update: [{ id: trip, end_date: null }] })).updated[0].end_date, undefined);
});

test("the job: a ping reads nothing; a list, a write and anything else are told apart", async () => {
  const untouchable = { collection() { throw new Error("a ping must not read the database"); } };
  assert.deepEqual(await handleTasks(untouchable, ME, { method: "GET", query: { job: "tasks", ping: "1" } }), { status: 200, body: { ok: true } });
  const db = fakeDb(seed());
  const list = await handleTasks(db, ME, { method: "GET", query: { job: "tasks" } });
  assert.equal(list.status, 200);
  assert.equal(list.body.tasks.length, 3);
  const write = await handleTasks(db, ME, { method: "POST", query: {}, body: { add: [{ title: "New thing", due_date: "2026-12-15", category: "work" }] } });
  assert.equal(write.body.added.length, 1);
  assert.equal((await handleTasks(db, ME, { method: "POST", query: {}, body: {} })).status, 400);
  assert.equal((await handleTasks(db, ME, { method: "DELETE", query: {} })).status, 405);
  // A ping is a GET: a POST with ping set is still a write, not a way round the checks.
  assert.equal((await handleTasks(db, ME, { method: "POST", query: { ping: "1" }, body: {} })).status, 400);
});

test("an empty call and an oversized one are refused before anything is read", async () => {
  const db = fakeDb(seed());
  assert.equal((await writeTasks(db, ME, {})).status, 400);
  const many = Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ title: `t${i}` }));
  assert.match((await writeTasks(db, ME, { add: many })).error, /At most 25/);
  assert.equal(db.raw("tasks").length, 5);
});
