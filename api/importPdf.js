// Upload → workspace page. Takes a PDF (base64), has Claude read it directly
// (layout, tables, checklists and all) and decide whether it belongs in a
// Document or a Whiteboard:
//   document   → editor-ready HTML for the rich-text editor (tiptap schema below)
//   whiteboard → a plain-text outline the client hands to /api/visualizeNotes
//
// The reply is NOT JSON: HTML inside a JSON string breaks on one bad escape, so
// the model answers with two header lines and then the body, raw.
import { verifyAuth } from "./_auth.js";
import { callLLM, llmConfigured } from "./_llm.js";
import { extractLinks, getDocumentProxy } from "unpdf";

const MAX_BYTES = 20 * 1024 * 1024; // keep well inside the API's 32 MB request cap

const SYSTEM = `You turn an uploaded PDF into a page in the user's notes workspace.

First decide the KIND:
- "document" for anything made mostly of prose, headings, lists, tables or checklists (reports, notes, prep sheets, articles, resumes, artifacts exported to PDF). Choose this whenever unsure.
- "whiteboard" only when the PDF is mainly a diagram, flowchart, mind map, slide deck of visuals or other spatial layout where the arrangement is the content.

Answer in exactly this shape, nothing before or after:
KIND: document|whiteboard
TITLE: <the document's own title, plain text>
---
<body>

BODY FOR KIND document — HTML for a tiptap rich-text editor:
- Transcribe the PDF verbatim, in visual reading order. Do not summarize, shorten, reword, or add anything.
- Leave out the title (it becomes the page name), page numbers and footers such as "1 / 6", and repeated running headers.
- A table that continues across a page break is ONE table; merge it. Separate tables stay separate.
- Allowed tags only: h1 h2 h3 p strong em u a ul ol li blockquote hr code br table tbody tr th td.
  Map the PDF's top section headings to h2 and sub-headings to h3.
- Tables: <table><tbody><tr><th><p>Header</p></th>…</tr><tr><td><p>Cell</p></td>…</tr></tbody></table>. Header row uses th; every cell's text is wrapped in <p>.
- Checklists / checkbox lists: <ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Item</p></li></ul>. Use data-checked="true" only for boxes shown ticked.
- Bullets: <ul><li><p>Item</p></li></ul>. Numbered: <ol><li><p>Item</p></li></ol>.
- Keep bold and italic where the PDF has them (e.g. a bold lead-in like <strong>Ask first:</strong>).
- Links: use ONLY the URLs listed under LINKS, in order, on the text they belong to: <a href="URL">text</a>. Never invent, guess or complete a URL; with no listed URL, leave the text plain.
- No class, style or id attributes. No <html>, <body> or code fences.

BODY FOR KIND whiteboard — a plain-text outline of every element and how they connect (one line per box, indented for hierarchy, "A -> B" for arrows), with all text verbatim.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    await verifyAuth(req);
  } catch {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!llmConfigured()) return res.status(500).json({ error: "LLM not configured (ANTHROPIC_API_KEY)" });

  const { pdf, filename } = req.body || {};
  const b64 = String(pdf || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!b64) return res.status(400).json({ error: "PDF required" });

  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return res.status(400).json({ error: "That file isn't a PDF" });
  }
  if (bytes.length > MAX_BYTES) return res.status(413).json({ error: "PDF is too large (20 MB max)" });

  // Link targets aren't visible to the model in the rendered page, so read them
  // from the PDF's link annotations and hand them over (in reading order).
  let links = [];
  try {
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    links = (await extractLinks(doc)).links || [];
  } catch { /* no links is fine */ }

  try {
    const raw = await callLLM({
      system: SYSTEM,
      content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } },
        {
          type: "text",
          text: `File name: ${String(filename || "upload.pdf").slice(0, 200)}\n\nLINKS (in reading order):\n${links.length ? links.map((u, i) => `${i + 1}. ${u}`).join("\n") : "(none)"}`,
        },
      ],
      maxTokens: 32000,
      effort: "low",
    });

    const parsed = parseReply(raw);
    if (!parsed.body) return res.status(502).json({ error: "Couldn't read that PDF. Try again." });
    return res.status(200).json({ ...parsed, title: parsed.title || stripExt(filename) || "Imported PDF" });
  } catch (err) {
    console.error("importPdf error:", err);
    return res.status(500).json({ error: err.message || "Import failed" });
  }
}

function stripExt(name) {
  return String(name || "").replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim();
}

function parseReply(text) {
  const s = String(text || "").replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/, "");
  const sep = s.indexOf("\n---");
  const head = sep >= 0 ? s.slice(0, sep) : "";
  let body = (sep >= 0 ? s.slice(sep + 4) : s).trim();
  const kind = /KIND:\s*whiteboard/i.test(head) ? "whiteboard" : "document";
  const title = (/TITLE:\s*(.+)/i.exec(head)?.[1] || "").trim();
  if (kind === "document") body = body.replace(/^```(?:html)?\s*/i, "").replace(/\s*```$/, "").trim();
  return { kind, title, body };
}
