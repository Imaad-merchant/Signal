// The whiteboard only draws words that are their own "text" object, but the model
// often writes a box's words on the box itself, which then shows up blank. This
// moves them into a centred label on top of the box, grouped with it.
const SHAPES = new Set(["rect", "roundedRect", "ellipse", "triangle", "diamond", "star"]);

export function labelShapes(objects) {
  return objects.flatMap((o) => {
    if (!o || !SHAPES.has(o.type) || typeof o.text !== "string") return [o];
    const { text, fontSize, fontFamily, textAlign, ...shape } = o;
    const w = Number(o.w), h = Number(o.h);
    if (!text.trim() || !(w > 0) || !(h > 0)) return [shape];
    const groupId = o.groupId || `g_${o.id}`;
    const pad = Math.min(8, w / 10);
    return [{ ...shape, groupId }, {
      id: `${o.id}_label`, type: "text", groupId,
      x: Number(o.x) + pad, y: Number(o.y), w: w - 2 * pad, h,
      text, color: "#e5e7eb", fontSize: Number(fontSize) || 18,
      fontFamily: fontFamily || "Inter, sans-serif", textAlign: textAlign || "center", verticalAlign: "middle",
    }];
  });
}
