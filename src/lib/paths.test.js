import { describe, it, expect } from "vitest";
import { basename, rootAliases } from "./paths";

describe("basename", () => {
  it("takes the last segment of a POSIX path", () => {
    expect(basename("/home/me/work/luma-chat")).toBe("luma-chat");
  });

  it("takes the last segment of a Windows path", () => {
    expect(basename("C:\\Users\\me\\work\\luma-chat")).toBe("luma-chat");
  });

  it("ignores a trailing separator", () => {
    expect(basename("/home/me/work/luma-chat/")).toBe("luma-chat");
    expect(basename("C:\\Users\\me\\luma-chat\\")).toBe("luma-chat");
  });

  it("passes a bare name through", () => {
    expect(basename("luma-chat")).toBe("luma-chat");
  });

  it("returns the input when there is no segment to take", () => {
    // Roots and folder chips render this directly, so an empty result would
    // leave a blank label where "/" should have been shown.
    expect(basename("/")).toBe("/");
    expect(basename("")).toBe("");
  });

  it("treats both separators as separators on any platform", () => {
    expect(basename("/home/me\\work/luma-chat")).toBe("luma-chat");
  });
});

describe("rootAliases", () => {
  it("uses the bare basename when no two roots collide", () => {
    expect(rootAliases(["/home/me/one/api", "/home/me/two/web"])).toEqual([
      "api",
      "web",
    ]);
  });

  it("qualifies colliding basenames with their parent folder", () => {
    expect(rootAliases(["/home/me/work/api", "/home/me/personal/api"])).toEqual([
      "work/api",
      "personal/api",
    ]);
  });

  it("qualifies collisions across Windows paths", () => {
    expect(rootAliases(["C:\\work\\api", "D:\\personal\\api"])).toEqual([
      "work/api",
      "personal/api",
    ]);
  });

  it("qualifies every member of a three-way collision", () => {
    // Matches Rust's RootSet::alias: no tie-break, all of them get a parent.
    expect(rootAliases(["/a/x/api", "/b/y/api", "/c/z/api"])).toEqual([
      "x/api",
      "y/api",
      "z/api",
    ]);
  });

  it("falls back to the bare basename when a colliding root has no parent", () => {
    expect(rootAliases(["/api", "/x/api"])).toEqual(["api", "x/api"]);
  });

  it("returns an empty list for no roots", () => {
    expect(rootAliases([])).toEqual([]);
  });
});
