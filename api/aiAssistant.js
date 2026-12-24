import { verifyAuth } from "./_auth.js";
import { callLLM, llmConfigured, imageBlock, parseJSON } from "./_llm.js";
import { askDolphin, shouldAskDolphin } from "./_dolphin.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let uid;
  try {
    ({ uid } = await verifyAuth(req));
  } catch {
    return res.status(401).json({ error: "Unauthorized" });
  }

  // The owner's chat is answered by Dolphin, with what it remembers about them.
  // Everything else, and anything Dolphin couldn't answer, goes to Claude below.
  const { messages: asked, tasks: allOfThem, categories: cats, imageUrls: images } = req.body || {};
  if (shouldAskDolphin({ uid, messages: asked, imageUrls: images })) {
    const minimal = (Array.isArray(allOfThem) ? allOfThem : []).map(({ id, title, due_date, category, status }) => ({ id, title, due_date, category, status }));
    const answer = await askDolphin({ messages: asked, tasks: minimal, categories: (Array.isArray(cats) ? cats : []).map(({ key, label, color }) => ({ key, label, color })) });
    if (answer) return res.status(200).json(answer);
  }

  if (!llmConfigured()) return res.status(500).json({ error: "LLM not configured (ANTHROPIC_API_KEY)" });

  try {
    const { messages, tasks, imageUrls, categories } = req.body;

    // Send ALL tasks with minimal fields so AI can see and act on every single one
    const allTasks = (tasks || []).map(t => ({
      id: t.id,
      title: t.title,
      due_date: t.due_date || null,
      category: t.category || null,
      status: t.status || "todo",
    }));

    const todayStr = new Date().toISOString().split("T")[0];

    const systemPrompt = `You are Signal — a smart AI co-pilot for calendar and project management. You have two modes:

MODE 1: DIRECT COMMANDS — When the user gives you a clear instruction about tasks (create, update, delete, move, etc.), execute it.

MODE 2: CONVERSATION → PROJECT — When the user talks naturally about a goal, plan, idea, or project, you AUTOMATICALLY:
1. Identify the project/initiative from the conversation
2. Create a category for it (with a fitting color)
3. Create a folder to group it
4. Break it down into actionable tasks with realistic due dates
5. Respond conversationally explaining what you set up

Examples of MODE 2 triggers:
- "I need to plan my birthday party for next month"
- "I'm starting a new startup idea — a food delivery app"
- "I have finals coming up in 3 weeks"
- "We need to launch the marketing campaign by Friday"
- "I want to learn guitar this summer"

For MODE 2, be smart about:
- Setting realistic timelines (spread tasks out, don't dump everything on one day)
- Choosing appropriate priorities (first steps = high, later steps = medium/low)
- Creating meaningful task titles (not generic — specific and actionable)
- Adding helpful descriptions to complex tasks
- Using today's date (${todayStr}) as reference for scheduling

CURRENT STATE:
- Today: ${todayStr}
- Total tasks: ${allTasks.length}
- ALL TASKS: ${JSON.stringify(allTasks)}
- Categories: ${JSON.stringify((categories || []).map(c => ({ key: c.key, label: c.label, color: c.color })))}

RESPONSE FORMAT — Always respond with JSON containing:
- "reply": your conversational response to the user
- "actions": array of actions to execute
- "project": (optional) if you created a project, include { "name": "Project Name", "taskCount": N, "folderName": "Folder Name" }

ACTION TYPES:

Task actions:
- { "action": "create", "title": "...", "due_date": "YYYY-MM-DD", "category": "category_key", "priority": "high|medium|low", "description": "..." }
- { "action": "update", "id": "task_id", "fields": { ... } }
- { "action": "delete", "id": "task_id" }
- { "action": "delete_all" }

Category actions:
- { "action": "create_category", "label": "Display Name", "color": "#hexcolor", "key": "lowercase_key" }

Folder actions:
- { "action": "create_folder", "name": "Folder Name", "categoryKeys": ["key1", "key2"] }

CRITICAL RULES:
1. BULK OPERATIONS: When "change ALL X to Y", scan EVERY task and generate update for EACH match.
2. SCREENSHOT EXTRACTION: Extract EVERY visible task/event from images.
3. Colors: Blue #4285f4 | Red #db4437 | Green #0f9d58 | Yellow #f4b400 | Purple #a142f4 | Orange #ff6d00 | Teal #009688 | Pink #e91e63 | Indigo #3f51b5 | Cyan #00bcd4 | Lime #8bc34a | Amber #ffc107
4. Order: Create categories FIRST, then folders, then tasks.
5. Always respond with valid JSON only. No markdown wrapping.
6. Be thorough and proactive — anticipate what the user needs.
7. When creating a project, aim for 5-15 well-structured tasks that cover the full scope.
8. Make your reply friendly and brief — summarize what you created, don't list every task.`;

    // Conversation → Anthropic messages. Images (Firebase download URLs) go in
    // as url image blocks ahead of the text of that turn.
    const llmMessages = [];
    for (const msg of (messages || [])) {
      const role = msg.role === "assistant" ? "assistant" : "user";
      const content = [];
      if (role === "user" && msg.imageUrls?.length) {
        for (const url of msg.imageUrls) content.push(imageBlock(url));
      }
      if (msg.content) content.push({ type: "text", text: String(msg.content) });
      if (!content.length) continue;
      llmMessages.push({ role, content });
    }
    if (!llmMessages.length || llmMessages[0].role !== "user") {
      llmMessages.unshift({ role: "user", content: [{ type: "text", text: "Hello." }] });
    }

    let content;
    try {
      content = await callLLM({ system: systemPrompt, messages: llmMessages, json: true, maxTokens: 16000, effort: "medium" });
    } catch (err) {
      console.error("AI Assistant LLM error:", err.message);
      return res.status(500).json({ reply: "Sorry, AI processing failed. Please try again.", actions: [] });
    }

    let parsed = parseJSON(content);
    if (!parsed || typeof parsed !== "object" || !Object.keys(parsed).length) parsed = { reply: content || "Sorry, I couldn't process that.", actions: [] };

    // Ensure shape is correct
    if (!parsed.reply) parsed.reply = "Done!";
    if (!Array.isArray(parsed.actions)) parsed.actions = [];

    return res.status(200).json(parsed);
  } catch (err) {
    console.error("AI Assistant error:", err);
    return res.status(500).json({ reply: "Sorry, something went wrong.", actions: [] });
  }
}
