import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import ToolActivity from "./ToolActivity";
import { TOOLS } from "../lib/tools";

const call = (overrides = {}) => ({
  id: "c1",
  name: "web_search",
  args: { query: "ollama tools" },
  status: "done",
  resultPreview: null,
  error: null,
  ...overrides,
});

describe("ToolActivity", () => {
  it("renders nothing when there are no calls", () => {
    const { container } = render(
      <ToolActivity toolCalls={[]} isStreaming={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  // The fallback labels an unknown tool with its raw name. If any tool in
  // `TOOLS` renders that way it has no TOOL_META entry, which is what left the
  // codebase tools showing `{"path":"…"}` instead of a readable summary.
  it("has a display label for every registered tool", () => {
    const calls = TOOLS.map((tool, i) =>
      call({ id: `c${i}`, name: tool.function.name, args: {} }),
    );
    render(<ToolActivity toolCalls={calls} isStreaming={true} />);

    for (const tool of TOOLS) {
      const name = tool.function.name;
      expect(screen.queryByText(`🔧 ${name}:`)).not.toBeInTheDocument();
    }
  });

  it("shows the identifying argument, not the raw JSON", () => {
    render(
      <ToolActivity
        toolCalls={[
          call({ name: "read_file", args: { path: "src/App.jsx" } }),
        ]}
        isStreaming={true}
      />,
    );

    expect(screen.getByText("📖 Read file:")).toBeInTheDocument();
    expect(screen.getByText("src/App.jsx")).toBeInTheDocument();
    expect(screen.queryByText(/"path"/)).not.toBeInTheDocument();
  });

  it("marks a call that is still running", () => {
    render(
      <ToolActivity
        toolCalls={[call({ status: "pending", args: { query: "react" } })]}
        isStreaming={true}
      />,
    );

    expect(screen.getByText("⏳")).toBeInTheDocument();
    expect(screen.getByText("running…")).toBeInTheDocument();
    expect(screen.getByText("react")).toBeInTheDocument();
  });

  it("marks a failed call", () => {
    render(
      <ToolActivity
        toolCalls={[call({ status: "error", error: "boom" })]}
        isStreaming={true}
      />,
    );

    expect(screen.getByText("❌")).toBeInTheDocument();
  });

  it("collapses finished calls behind a summary that expands", () => {
    render(
      <ToolActivity
        toolCalls={[call(), call({ id: "c2" })]}
        isStreaming={false}
      />,
    );

    expect(screen.getByText(/Used 2 tools/)).toBeInTheDocument();
    expect(screen.queryByText("ollama tools")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button"));

    expect(screen.getAllByText("ollama tools")).toHaveLength(2);
  });

  it("counts failures in the summary", () => {
    render(
      <ToolActivity
        toolCalls={[call(), call({ id: "c2", status: "error", error: "boom" })]}
        isStreaming={false}
      />,
    );

    expect(screen.getByText(/\(1 error\)/)).toBeInTheDocument();
  });

  it("shows the HTTP status of a fetched page", () => {
    render(
      <ToolActivity
        toolCalls={[
          call({
            name: "web_fetch",
            args: { url: "https://example.com" },
            resultPreview: JSON.stringify({ httpStatus: 200 }),
          }),
        ]}
        isStreaming={true}
      />,
    );

    expect(screen.getByText("[200]")).toBeInTheDocument();
  });
});
