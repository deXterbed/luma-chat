import { describe, it, expect } from "vitest";
import { buildTitleMessages, parseTitle } from "./chatTitle";

describe("buildTitleMessages", () => {
  it("builds a system + user pair asking for a title only", () => {
    const msgs = buildTitleMessages([
      { role: "user", content: "What is RAG?" },
      { role: "assistant", content: "Retrieval-augmented generation…" },
    ]);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toMatch(/ONLY/);
    expect(msgs[0].content).toMatch(/6 words/);
    expect(msgs[1].role).toBe("user");
    expect(msgs[1].content).toContain("What is RAG?");
  });

  it("labels roles as User/Assistant in the transcript", () => {
    const msgs = buildTitleMessages([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ]);
    expect(msgs[1].content).toMatch(/User: hi/);
    expect(msgs[1].content).toMatch(/Assistant: hello/);
  });

  it("truncates long content to keep the call small", () => {
    const msgs = buildTitleMessages([
      { role: "assistant", content: "x".repeat(2000) },
    ]);
    expect(msgs[1].content).not.toContain("x".repeat(500));
  });
});

describe("parseTitle", () => {
  it("returns a plain title unchanged", () => {
    expect(parseTitle("Vector Search Basics")).toBe("Vector Search Basics");
  });

  it("strips quotes, emphasis, and trailing punctuation", () => {
    expect(parseTitle('"Vector Search."')).toBe("Vector Search");
    expect(parseTitle("**Vector Search**.")).toBe("Vector Search");
    expect(parseTitle("`Vector Search`")).toBe("Vector Search");
  });

  it("drops a Title: prefix", () => {
    expect(parseTitle("Title: Vector Search")).toBe("Vector Search");
    expect(parseTitle("title - Vector Search")).toBe("Vector Search");
  });

  it("extracts the title from a fenced block", () => {
    expect(parseTitle("```\nVector Search\n```")).toBe("Vector Search");
  });

  it("takes the first non-empty line and collapses whitespace", () => {
    expect(parseTitle("\n\n  Vector   Search  \nmore")).toBe("Vector Search");
  });

  it("keeps a trailing question mark", () => {
    expect(parseTitle("What is RAG?")).toBe("What is RAG?");
  });

  it("caps the title at 60 characters", () => {
    expect(parseTitle("x".repeat(200))).toHaveLength(60);
  });

  it("returns empty for unusable input", () => {
    expect(parseTitle("")).toBe("");
    expect(parseTitle(null)).toBe("");
    expect(parseTitle("...")).toBe("");
  });
});
