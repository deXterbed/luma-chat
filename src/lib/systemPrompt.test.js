import {
  buildMainChatSystemPrompt,
  buildSideChatSystemPrompt,
  buildSystemMessages,
} from "./systemPrompt";

const FIXED_DATE = new Date("2026-06-12T10:00:00Z");

describe("buildMainChatSystemPrompt", () => {
  it("includes web tool names when web search is enabled", () => {
    const prompt = buildMainChatSystemPrompt({
      webSearchEnabled: true,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("web_search");
    expect(prompt).toContain("web_fetch");
  });

  it("does not invite the model to use web tools when disabled", () => {
    const prompt = buildMainChatSystemPrompt({
      webSearchEnabled: false,
      now: FIXED_DATE,
    });
    expect(prompt).not.toContain(
      "use your tools (get_current_time, web_search, web_fetch)",
    );
  });

  it("explicitly forbids web tools when disabled", () => {
    const prompt = buildMainChatSystemPrompt({
      webSearchEnabled: false,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("Do not call web_search or web_fetch");
  });

  it("defaults to web search enabled", () => {
    const prompt = buildMainChatSystemPrompt({ now: FIXED_DATE });
    expect(prompt).toContain("web_search");
  });

  it("injects the current date", () => {
    const prompt = buildMainChatSystemPrompt({
      webSearchEnabled: true,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("2026-06-12");
  });

  it("does not mention file tools in ordinary chat mode", () => {
    const prompt = buildMainChatSystemPrompt({ now: FIXED_DATE });
    expect(prompt).not.toContain("read_file");
    expect(prompt).not.toContain("search_code");
  });
});

describe("both prompts in codebase mode", () => {
  // The chat-mode wording would actively fight repository exploration if it
  // leaked into codebase mode: it forbids mentioning failures and caps the
  // response at 8 tool calls.
  const cases = [
    ["main", (options) => buildMainChatSystemPrompt(options)],
    ["side", (options) => buildSideChatSystemPrompt(options)],
  ];

  for (const [label, build] of cases) {
    it(`${label}: names the file tools and keeps paths relative`, () => {
      const prompt = build({ codebase: true, now: FIXED_DATE });
      expect(prompt).toContain("read_file");
      expect(prompt).toContain("search_code");
      expect(prompt).toContain("list_dir");
      expect(prompt).toContain("relative to the project root");
    });

    it(`${label}: drops the chat-mode failure-hiding and call-cap wording`, () => {
      const prompt = build({ codebase: true, now: FIXED_DATE });
      expect(prompt).not.toContain("Never mention tool failures");
      expect(prompt).not.toContain("no more than 8 tool calls");
      expect(prompt).toContain("try a different path or query");
    });

    // An unscoped search walks the whole tree — 15x the cost of a scoped one on
    // a real repo — so the prompt asks the model to narrow once it knows where.
    it(`${label}: asks the model to scope searches rather than sweep the repo`, () => {
      const prompt = build({ codebase: true, now: FIXED_DATE });
      expect(prompt).toContain("scope the search with path or glob");
      // Only in codebase mode: there is nothing to scope without the file tools.
      expect(build({ codebase: false, now: FIXED_DATE })).not.toContain(
        "scope the search",
      );
    });

    it(`${label}: still applies those clauses in chat mode`, () => {
      const prompt = build({ codebase: false, now: FIXED_DATE });
      expect(prompt).toContain("Never mention tool failures");
      expect(prompt).not.toContain("relative to the project root");
    });
  }
});

describe("buildSideChatSystemPrompt", () => {
  it("includes web tool guidance when web search is enabled", () => {
    const prompt = buildSideChatSystemPrompt({
      webSearchEnabled: true,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("use your tools");
    expect(prompt).not.toContain("Do not call web_search");
  });

  it("explicitly forbids web tools when disabled", () => {
    const prompt = buildSideChatSystemPrompt({
      webSearchEnabled: false,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("Do not call web_search or web_fetch");
  });

  it("defaults to web search enabled", () => {
    const prompt = buildSideChatSystemPrompt({ now: FIXED_DATE });
    expect(prompt).not.toContain("Do not call web_search");
  });

  it("injects the current date", () => {
    const prompt = buildSideChatSystemPrompt({
      webSearchEnabled: true,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("2026-06-12");
  });
});

// Several folders can be attached at once. The model has to know their names
// to pass one as `root`, and absolute paths must never reach the prompt.
describe("multiple attached folders", () => {
  const FOLDERS = ["/home/me/work/api", "/home/me/work/web"];

  it("lists every folder by basename, with no absolute path", () => {
    const prompt = buildMainChatSystemPrompt({
      codebase: true,
      roots: FOLDERS,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("folders are attached: api, web");
    expect(prompt).toContain('root: "web"');
    expect(prompt).not.toContain("/home/me");
  });

  // A search hit reads `web:src/app.ts`. Without this the model strips the
  // prefix itself and the read lands on the primary root, wasting a round.
  it("connects a folder:path label to the root to pass", () => {
    const prompt = buildMainChatSystemPrompt({
      codebase: true,
      roots: FOLDERS,
      now: FIXED_DATE,
    });
    expect(prompt).toContain('"web:src/app.ts"');
    expect(prompt).toContain("the part before the colon as root");
  });

  it("says folder, not folders, when only one is attached", () => {
    const prompt = buildMainChatSystemPrompt({
      codebase: true,
      roots: [FOLDERS[0]],
      now: FIXED_DATE,
    });
    expect(prompt).toContain("relative to the project root");
    expect(prompt).not.toContain("folders are attached");
  });

  // Mirrors `RootSet::alias` — two roots sharing a basename are told apart by
  // their parent so both stay addressable.
  it("qualifies colliding basenames with the parent folder", () => {
    const prompt = buildMainChatSystemPrompt({
      codebase: true,
      roots: ["/home/me/work/api", "/home/me/personal/api"],
      now: FIXED_DATE,
    });
    expect(prompt).toContain("work/api, personal/api");
    expect(prompt).not.toContain("/home/me");
  });

  it("surfaces the folder names in the side-chat prompt too", () => {
    const prompt = buildSideChatSystemPrompt({
      codebase: true,
      roots: FOLDERS,
      now: FIXED_DATE,
    });
    expect(prompt).toContain("folders are attached: api, web");
  });
});

describe("buildSystemMessages", () => {
  const BASE = {
    webSearchEnabled: false,
    codebase: false,
    roots: [],
    now: FIXED_DATE,
  };

  it("opens with the main chat prompt", () => {
    const { messages, appSystemPrompt } = buildSystemMessages(BASE);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual({
      role: "system",
      content: buildMainChatSystemPrompt(BASE),
    });
    expect(appSystemPrompt).toBe(messages[0].content);
  });

  it("uses the side chat prompt when compact", () => {
    const { messages } = buildSystemMessages({ ...BASE, compact: true });

    expect(messages[0].content).toBe(buildSideChatSystemPrompt(BASE));
  });

  it("appends the parent conversation as its own system message", () => {
    const { messages } = buildSystemMessages({
      ...BASE,
      compact: true,
      contextMessages: [
        { role: "user", content: "what is rag" },
        { role: "assistant", content: "retrieval augmented generation" },
      ],
    });

    expect(messages).toHaveLength(2);
    expect(messages[1].role).toBe("system");
    expect(messages[1].content).toContain("recent conversation from the main chat");
    expect(messages[1].content).toContain("User: what is rag");
    expect(messages[1].content).toContain(
      "Assistant: retrieval augmented generation",
    );
  });

  it("adds no context message when the parent conversation is empty", () => {
    expect(
      buildSystemMessages({ ...BASE, compact: true, contextMessages: [] })
        .messages,
    ).toHaveLength(1);
    expect(
      buildSystemMessages({ ...BASE, compact: true, contextMessages: null })
        .messages,
    ).toHaveLength(1);
  });

  it("keeps only the ten most recent parent messages", () => {
    const contextMessages = Array.from({ length: 12 }, (_, i) => ({
      role: "user",
      content: `m${i}`,
    }));

    const [, ctx] = buildSystemMessages({
      ...BASE,
      compact: true,
      contextMessages,
    }).messages;

    expect(ctx.content.match(/User: /g)).toHaveLength(10);
    expect(ctx.content).not.toContain("User: m0\n");
    expect(ctx.content).not.toContain("User: m1\n");
    expect(ctx.content).toContain("User: m11");
  });

  it("truncates an over-long transcript from the front", () => {
    const [, ctx] = buildSystemMessages({
      ...BASE,
      compact: true,
      contextMessages: [{ role: "user", content: "x".repeat(5000) }],
    }).messages;

    const transcript = ctx.content.split("\n\n")[1];

    expect(transcript.startsWith("…")).toBe(true);
    expect(transcript).toHaveLength(4001);
  });
});
