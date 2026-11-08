// Conversation title generation via a dedicated one-shot model call.
//
// A chat's title starts as its first message truncated to 60 characters (see
// `useChatSession`). Regenerating it uses the same shape as follow-up
// generation (`followups.js`): a separate inference whose only job is the
// title, so the model can't answer the conversation instead of naming it.

// Build the messages for the title call. `recentMessages` is a slice of the
// conversation (role + content); each message is truncated so a long answer
// doesn't blow out the context for this small call.
export function buildTitleMessages(recentMessages) {
  const transcript = recentMessages
    .map((m) => {
      const who = m.role === "user" ? "User" : "Assistant";
      const content = typeof m.content === "string" ? m.content : "";
      return `${who}: ${content.slice(0, 400)}`;
    })
    .join("\n\n");

  return [
    {
      role: "system",
      content:
        "You name chat conversations for a research workbench. Reply with ONLY the title: at most 6 words, no quotes, no markdown, no trailing punctuation, no explanation.",
    },
    {
      role: "user",
      content: `Conversation so far:\n\n${transcript}\n\nTitle:`,
    },
  ];
}

// Pull a title out of the call's raw content. Tolerates models that answer in a
// sentence or wrap the title in quotes/fences, and models that prefix it with
// "Title:". Returns "" when there is nothing usable, so the caller keeps the
// existing title.
export function parseTitle(raw) {
  if (typeof raw !== "string") return "";
  const fenced = raw.match(/```[\w-]*\s*([\s\S]*?)```/);
  const source = fenced ? fenced[1] : raw;
  const line =
    source
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  // Peel wrapping decoration (quotes, backticks, emphasis, headings) and
  // trailing punctuation in any order — `**Title**.` needs both passes.
  let title = line.replace(/^title\s*[:\-—]\s*/i, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) {
    title = title
      .replace(/^[#>*_"'`]+/, "")
      .replace(/[#*_"'`]+$/, "")
      .replace(/[.!:;,]+$/, "")
      .trim();
  }
  return title.slice(0, 60).trim();
}
