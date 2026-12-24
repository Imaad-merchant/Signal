import test from "node:test";
import assert from "node:assert/strict";
import { labelShapes } from "./_whiteboard.js";

test("words written on a box become a label over it; everything else is untouched", () => {
  const text = { id: "t", type: "text", x: 1, y: 2, w: 3, h: 4, text: "hi" };
  const arrow = { id: "a", type: "arrow", x1: 0, y1: 0, x2: 9, y2: 9 };
  const plain = { id: "p", type: "rect", x: 0, y: 0, w: 10, h: 10 };
  const out = labelShapes([{ id: "b", type: "roundedRect", x: 100, y: 400, w: 200, h: 80, color: "#3b82f6", text: "Bake" }, text, arrow, plain]);
  assert.equal(out.length, 5);
  assert.deepEqual(out[0], { id: "b", type: "roundedRect", x: 100, y: 400, w: 200, h: 80, color: "#3b82f6", groupId: "g_b" });
  assert.equal(out[1].type, "text");
  assert.equal(out[1].text, "Bake");
  assert.equal(out[1].groupId, "g_b");
  assert.deepEqual([out[1].x, out[1].y, out[1].w, out[1].h], [108, 400, 184, 80]);
  assert.deepEqual(out.slice(2), [text, arrow, plain]);
  assert.equal(labelShapes([{ ...plain, text: " " }]).length, 1);
});
