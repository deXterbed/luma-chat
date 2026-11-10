import { describe, it, expect } from "vitest";
import { buildSideChatTree, buildTabRows } from "./sideChatTree";

const sc = (id, parentSideChatId = null) => ({ id, parentSideChatId });
const ids = (row) => row.map((s) => s.id);

describe("buildSideChatTree", () => {
  it("returns empty structures when there are no side chats", () => {
    const { ordered, labels, childrenByParent } = buildSideChatTree([]);

    expect(ordered).toEqual([]);
    expect(labels).toEqual({});
    expect(childrenByParent.size).toBe(0);
  });

  it("labels top-level chats in creation order", () => {
    const { ordered, labels } = buildSideChatTree([sc("a"), sc("b"), sc("c")]);

    expect(ids(ordered)).toEqual(["a", "b", "c"]);
    expect(labels).toEqual({ a: "1", b: "2", c: "3" });
  });

  it("keeps children directly after their parent rather than in creation order", () => {
    // "late" was created last but is a child of the first top-level chat, so it
    // must precede "second" in display order.
    const sideChats = [sc("first"), sc("second"), sc("late", "first")];

    const { ordered, labels } = buildSideChatTree(sideChats);

    expect(ids(ordered)).toEqual(["first", "late", "second"]);
    expect(labels).toEqual({ first: "1", late: "1.1", second: "2" });
  });

  it("numbers siblings by creation order at every depth", () => {
    const sideChats = [
      sc("a"),
      sc("b", "a"),
      sc("c", "a"),
      sc("d", "b"),
      sc("e", "b"),
    ];

    const { ordered, labels } = buildSideChatTree(sideChats);

    expect(ids(ordered)).toEqual(["a", "b", "d", "e", "c"]);
    expect(labels).toEqual({
      a: "1",
      b: "1.1",
      d: "1.1.1",
      e: "1.1.2",
      c: "1.2",
    });
  });

  it("treats a chat whose parent no longer exists as top-level", () => {
    const sideChats = [sc("a"), sc("orphan", "deleted"), sc("b")];

    const { ordered, labels, childrenByParent } = buildSideChatTree(sideChats);

    expect(ids(ordered)).toEqual(["a", "orphan", "b"]);
    expect(labels).toEqual({ a: "1", orphan: "2", b: "3" });
    expect(ids(childrenByParent.get(null))).toEqual(["a", "orphan", "b"]);
    expect(childrenByParent.has("deleted")).toBe(false);
  });

  it("exposes children keyed by parent for row building", () => {
    const sideChats = [sc("a"), sc("b", "a")];

    const { childrenByParent } = buildSideChatTree(sideChats);

    expect(ids(childrenByParent.get(null))).toEqual(["a"]);
    expect(ids(childrenByParent.get("a"))).toEqual(["b"]);
  });
});

describe("buildTabRows", () => {
  // a(1) ─┬─ b(1.1) ── d(1.1.1)
  //       └─ c(1.2)
  const sideChats = [
    sc("a"),
    sc("b", "a"),
    sc("c", "a"),
    sc("d", "b"),
  ];

  const rowsFor = (activeId) => {
    const { childrenByParent } = buildSideChatTree(sideChats);
    return buildTabRows(childrenByParent, sideChats, activeId).map(ids);
  };

  it("returns no rows when there are no side chats", () => {
    const rows = buildTabRows(new Map(), [], null);

    expect(rows).toEqual([]);
  });

  it("shows only the root row when no tab is active", () => {
    expect(rowsFor(null)).toEqual([["a"]]);
  });

  it("lists the active tab's children, but no deeper rows", () => {
    // "a" is active: its children b/c get a row, their children (d) do not.
    expect(rowsFor("a")).toEqual([["a"], ["b", "c"]]);
  });

  it("adds no row of its own for an active leaf", () => {
    expect(rowsFor("c")).toEqual([["a"], ["b", "c"]]);
  });

  it("returns one row per level along the path to the active tab", () => {
    expect(rowsFor("d")).toEqual([["a"], ["b", "c"], ["d"]]);
  });

  it("keeps an orphaned active chat and its children visible", () => {
    const chats = [sc("a"), sc("orphan", "deleted"), sc("child", "orphan")];
    const { childrenByParent } = buildSideChatTree(chats);

    const rows = buildTabRows(childrenByParent, chats, "child").map(ids);

    expect(rows).toEqual([["a", "orphan"], ["child"]]);
  });

  it("returns the same side chat objects it was given", () => {
    const { childrenByParent } = buildSideChatTree(sideChats);

    const rows = buildTabRows(childrenByParent, sideChats, "d");

    expect(rows[0][0]).toBe(sideChats[0]);
    expect(rows[1][0]).toBe(sideChats[1]);
  });
});
