// Pure collaborators extracted from `streamChat` in `ollama.js`.
//
// Each function here owns ONE responsibility of the streaming tool-calling
// loop and is independently testable. `streamChat` remains the thin
// coordinator (Controller stereotype) that wires these together with the
// Tauri event listeners and the round loop.

import { FILE_TOOL_NAMES, WEB_TOOL_NAMES } from "./tools";

const WEB_TOOLS = new Set(WEB_TOOL_NAMES);
const FILE_TOOLS = new Set(FILE_TOOL_NAMES);

// -----------------------------------------------------------------------------
// Tool-call normalization
// -----------------------------------------------------------------------------

// Map a raw Ollama `tool_calls` array into the normalized shape we keep in
// state: { function: { name, arguments: object } }. String arguments are
// parsed as JSON (Ollama sends them as a JSON string), with a {} fallback.
// When a string fails to parse, `parseError` is set with the JSON.parse error
// message so `runToolCalls` can feed it back to the model instead of silently
// running the tool with empty args.
export function normalizeToolCalls(toolCalls) {
  return toolCalls.map((tc) => {
    const raw = tc.function?.arguments;
    let args = {};
    let parseError;
    if (typeof raw === "string") {
      try {
        args = JSON.parse(raw);
      } catch (e) {
        parseError = e?.message || String(e);
      }
    } else if (raw && typeof raw === "object") {
      args = raw;
    }
    const entry = { function: { name: tc.function?.name, arguments: args } };
    if (parseError) entry.parseError = parseError;
    return entry;
  });
}

// -----------------------------------------------------------------------------
// Stream-line parsing
// -----------------------------------------------------------------------------

// Apply one streamed JSON line to the per-round `state`, mutating its
// `content`, `thinking`, `toolCalls`, and `doneReason` fields and firing the
// callbacks.
//
// `state` only needs those three fields here; the orchestrator also keeps
// requestId/finalContent/error/resolve on the same object but those are
// managed by the done/error listeners, not here.
//
// Only a NON-EMPTY `tool_calls` array overwrites `state.toolCalls` — some
// models/Ollama emit a trailing chunk with `tool_calls: []`, which would
// otherwise wipe calls captured earlier in the round and end it with zero
// tool calls so the loop finalizes early (and the tool never runs).
export function applyStreamLine(line, state, { onToken, onThinking, signal }) {
  const text = line?.message?.content;
  if (typeof text === "string" && text.length > 0) {
    state.content += text;
    if (!signal?.aborted) onToken?.(text, state.content);
  }

  const thinking = line?.message?.thinking;
  if (typeof thinking === "string" && thinking.length > 0) {
    state.thinking += thinking;
    if (!signal?.aborted) onThinking?.(thinking, state.thinking);
  }

  // Ollama's last line carries `done_reason`: "stop" when the model finished,
  // "length" when its output cap cut the answer off mid-sentence. It's the only
  // stream signal that separates those two, and `contentChars` can't — a
  // truncated final answer and a deliberately short one look identical without
  // it.
  if (typeof line?.done_reason === "string" && line.done_reason.length > 0) {
    state.doneReason = line.done_reason;
  }

  if (
    Array.isArray(line?.message?.tool_calls) &&
    line.message.tool_calls.length > 0
  ) {
    state.toolCalls = normalizeToolCalls(line.message.tool_calls);
  }
}

// -----------------------------------------------------------------------------
// Round-limit policy
// -----------------------------------------------------------------------------

const FORCE_FINAL_MSG =
  "You have reached the tool-use limit and can no longer call tools. Write your final answer now using only the information gathered from the tool results above. Do not claim you lack access to real-time or live data — base your answer on what was already retrieved.";

const WRAP_UP_MSG =
  "You have done extensive research. Write your final answer now based on everything gathered above. You may make one more tool call if truly necessary, but aim to conclude.";

const WEB_SEARCH_NUDGE_MSG =
  "You have made many web searches. The search provider (DuckDuckGo) rate-limits heavy use, so stop searching now and write your final answer from what you have already gathered. Do not call web_search or web_fetch again.";

// Returns the system messages to inject before the round-`round` call,
// given the configured limits. May return more than one (e.g. wrap-up +
// nudge are mutually exclusive in practice, but force-final + nudge are
// not — except force-final suppresses the nudge, mirroring the original).
//
// `hardCap` is null for unlimited; otherwise once `round >= hardCap` the
// force-final message is emitted (and tools are stripped for that round
// by the orchestrator).
export function systemMessagesForRound(round, { hardCap, maxToolRounds, webSearchNudgeAt, budgetExhausted }) {
  const forceFinal = (hardCap !== null && round >= hardCap) || budgetExhausted;
  const msgs = [];
  if (forceFinal) {
    msgs.push({ role: "system", content: FORCE_FINAL_MSG });
  } else if (round === maxToolRounds) {
    msgs.push({ role: "system", content: WRAP_UP_MSG });
  }
  if (!forceFinal && round === webSearchNudgeAt) {
    msgs.push({ role: "system", content: WEB_SEARCH_NUDGE_MSG });
  }
  return msgs;
}

// -----------------------------------------------------------------------------
// Request body construction
// -----------------------------------------------------------------------------

// Build the Ollama `/api/chat` request body for one round. `includeTools`
// is false on the forced-final round (and when no tools are configured).
// `numCtx`/`temperature` come from Settings (both were hardcoded here, and 8192
// is too small to hold a source file, let alone read one).
export function buildRequestBody(
  model,
  messages,
  { tools, think, includeTools, numCtx, temperature },
) {
  const body = {
    model,
    messages,
    stream: true,
    options: {
      temperature: temperature ?? 0.7,
      num_ctx: numCtx ?? 8192,
    },
  };
  if (includeTools && tools && tools.length > 0) body.tools = tools;
  if (think !== undefined) body.think = think;
  return body;
}

// -----------------------------------------------------------------------------
// Content post-processing
// -----------------------------------------------------------------------------

const LEAKED_TOOL_CALL_RE = /<tool_call>[\s\S]*?<\/tool_call>/g;

export function stripLeakedToolCallXml(content) {
  return content.replace(LEAKED_TOOL_CALL_RE, "").trim();
}

// -----------------------------------------------------------------------------
// Tool-call execution
// -----------------------------------------------------------------------------

const NO_EXECUTOR_MSG = "Error: no tool executor registered";

// ponytail: cap concurrent tool calls at 3. DuckDuckGo rate-limits heavy use
// (see WEB_SEARCH_NUDGE_MSG), and firing many requests at once trips it faster
// than the same number sequential. 3 is a balance between latency (a round of
// N searches completes in ~max latency, not sum) and provider politeness. Raise
// only if a provider proves tolerant; lower if rate-limit errors appear.
const TOOL_CONCURRENCY = 3;

// Run one tool call, returning its result. parseError calls short-circuit to a
// descriptive error string without invoking executeTool (so the model can retry
// with valid JSON instead of getting an empty-args result it can't recover from).
async function runOne(call, executeTool) {
  const name = call.function.name;
  if (call.parseError) {
    return `Error: could not parse arguments for ${name} (${call.parseError}). Please retry the tool call with valid JSON arguments.`;
  }
  if (!executeTool) return NO_EXECUTOR_MSG;
  try {
    return await executeTool(name, call.function.arguments || {});
  } catch (err) {
    return `Error executing ${name}: ${err.message || err}`;
  }
}

// Classify a tool result the same way the loop does. `Error: QUOTA:` is called
// out separately because the orchestrator ends the whole stream on it rather
// than re-prompting. Exported so the agent log reports the same verdict the
// harness acted on, instead of a second opinion that could drift.
export function classifyToolResult(result) {
  if (typeof result !== "string") return "non-string";
  if (result.startsWith("Error: QUOTA:")) return "quota";
  if (result.startsWith("Error")) return "error";
  return "ok";
}

/** Names an injected policy message, for the log — identity, not re-matching. */
export function messageKind(content) {
  if (content === FORCE_FINAL_MSG) return "FORCE_FINAL";
  if (content === WRAP_UP_MSG) return "WRAP_UP";
  if (content === WEB_SEARCH_NUDGE_MSG) return "WEB_SEARCH_NUDGE";
  return "OTHER";
}

// Execute a batch of tool calls, appending each result to `workingMessages`
// as a `role: "tool"` message and firing the onToolCall/onToolResult
// callbacks. Returns `{ allFailed, quotaError, results, timings }` so the
// orchestrator can decide whether to short-circuit (and the agent log can
// report what each call cost and returned).
//
// Calls in a round run **concurrently** (capped at TOOL_CONCURRENCY) so a
// batch of N web searches completes in ~max latency rather than sum. To keep
// the UI responsive, all `onToolCall` callbacks fire upfront in issue order
// (so every "searching…" indicator appears immediately), then `onToolResult`
// callbacks and `workingMessages` appends happen in issue order after the
// batch settles — Ollama expects tool results in the same order as tool_calls.
//
// - `allFailed`: every result was an `Error: …` string (or the executor
//   threw / was missing). The orchestrator uses this to force a wrap-up.
// - `quotaError`: some result was an `Error: QUOTA: …` string. The
//   orchestrator stops the whole stream — quota/auth failures won't recover
//   on retry, so re-prompting for a final answer would just fail again.
//
// The optional `index` passed to onToolCall/onToolResult is the call's position
// in `toolCalls`, letting the caller track multiple in-flight calls (the
// serial single-callId pattern doesn't hold once calls overlap).
export async function runToolCalls(toolCalls, executeTool, workingMessages, { onToolCall, onToolResult }) {
  // Fire every onToolCall upfront in issue order so the UI shows all in-flight
  // indicators before any result lands.
  for (let i = 0; i < toolCalls.length; i++) {
    onToolCall?.(toolCalls[i].function.name, toolCalls[i].function.arguments || {}, i);
  }

  // Run in concurrency-capped chunks; collect results indexed by call position
  // so we can append to workingMessages in issue order regardless of completion
  // order. Per-call wall time is kept too: with calls running concurrently, the
  // batch's latency is the max, and the slow one is what the log needs to name.
  const results = new Array(toolCalls.length);
  const timings = new Array(toolCalls.length);
  for (let start = 0; start < toolCalls.length; start += TOOL_CONCURRENCY) {
    const chunk = toolCalls.slice(start, start + TOOL_CONCURRENCY);
    const settled = await Promise.all(
      chunk.map(async (call, offset) => {
        const began = Date.now();
        const result = await runOne(call, executeTool);
        timings[start + offset] = Date.now() - began;
        return result;
      }),
    );
    for (let i = 0; i < settled.length; i++) {
      results[start + i] = settled[i];
    }
  }

  let allFailed = true;
  let quotaError = false;
  for (let i = 0; i < toolCalls.length; i++) {
    const result = results[i];
    const name = toolCalls[i].function.name;

    if (typeof result !== "string" || !result.startsWith("Error")) {
      allFailed = false;
    }
    if (typeof result === "string" && result.startsWith("Error: QUOTA:")) {
      quotaError = true;
    }

    onToolResult?.(name, result, i);
    workingMessages.push({
      role: "tool",
      content: typeof result === "string" ? result : JSON.stringify(result),
    });
  }

  return { allFailed, quotaError, results, timings };
}

// -----------------------------------------------------------------------------
// Tool budget
// -----------------------------------------------------------------------------

// What one stream may spend on tools. Web and file spend are separate: a search
// is a single network call, while a repo sweep is dozens of reads and every
// round re-sends the whole transcript, so bytes bound the file tools as much as
// the call count. Charging happens once per round, after the tools ran, so
// either budget can overshoot by one round's batch. Failed calls count too —
// they still cost a round, and for web tools a request.
export function createToolBudget({
  maxSearches = 0,
  maxFileCalls = 0,
  maxFileBytes = 0,
  initialFileCalls = 0,
  initialFileBytes = 0,
} = {}) {
  let webCalls = 0;
  let fileCalls = initialFileCalls;
  let fileBytes = initialFileBytes;
  let exhausted = false;

  return {
    get webCalls() {
      return webCalls;
    },
    get fileCalls() {
      return fileCalls;
    },
    get fileBytes() {
      return fileBytes;
    },
    get exhausted() {
      return exhausted;
    },

    charge(toolCalls, results) {
      if (maxSearches > 0) {
        webCalls += toolCalls.filter((tc) =>
          WEB_TOOLS.has(tc.function.name),
        ).length;
        if (webCalls >= maxSearches) exhausted = true;
      }

      if (maxFileCalls > 0 || maxFileBytes > 0) {
        for (let i = 0; i < toolCalls.length; i++) {
          if (!FILE_TOOLS.has(toolCalls[i].function.name)) continue;
          fileCalls += 1;
          const result = results[i];
          if (typeof result === "string") fileBytes += result.length;
        }
        if (
          (maxFileCalls > 0 && fileCalls >= maxFileCalls) ||
          (maxFileBytes > 0 && fileBytes >= maxFileBytes)
        ) {
          exhausted = true;
        }
      }
    },

    // The shape the agent log records at the end of a round and of the stream.
    snapshot() {
      return { webCalls, fileCalls, fileBytes, budgetExhausted: exhausted };
    },
  };
}
