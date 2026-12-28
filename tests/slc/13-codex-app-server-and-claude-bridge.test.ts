import { describe, expect, it, vi } from "vitest";
import {
  buildCodexServerRequestRejection,
  getCodexServerState,
  handleCodexRpcLine,
  invalidateCodexSessionForConversation,
  type CodexAppServerState,
} from "@/lib/cli-providers/codex-app-server";
import {
  invalidateClaudeSessionForConversation,
  parseClaudeStreamJsonLine,
} from "@/lib/cli-providers/exec-claude";
import type { ActiveAcpTurnSession } from "@/lib/cli-providers/types";

function makeFakeSession(sessionId: string): ActiveAcpTurnSession {
  return {
    sessionId,
    modelId: "gpt-5",
    conversationKey: "conv:test-1",
    planMode: false,
    mcpToolSig: "",
    turnId: "turn-1",
    sentCount: 1,
    lastSentMsgSig: "sig-1",
    lastUserMsgSig: "user-sig-1",
    userTurnCount: 1,
    lastResponseControls: "",
    busy: false,
    lastUsedAt: Date.now(),
  };
}

describe("Codex app-server daemon bridge", () => {
  it("declines all native Codex approvals and tool calls to preserve Bitter AI checkpoints", () => {
    expect(buildCodexServerRequestRejection("item/commandExecution/requestApproval")).toEqual({
      decision: "decline",
    });
    expect(buildCodexServerRequestRejection("item/fileChange/requestApproval")).toEqual({
      decision: "decline",
    });
    expect(buildCodexServerRequestRejection("execCommandApproval")).toEqual({
      decision: "denied",
    });
    expect(buildCodexServerRequestRejection("applyPatchApproval")).toEqual({
      decision: "denied",
    });
    expect(buildCodexServerRequestRejection("item/permissions/requestApproval")).toEqual({
      permissions: {},
      scope: "turn",
    });
    const toolReject = buildCodexServerRequestRejection("item/tool/call");
    expect(toolReject.success).toBe(false);
    expect(String(toolReject.errorMessage)).toContain("<tool_call>");
    expect(buildCodexServerRequestRejection("item/tool/requestUserInput")).toEqual({
      answers: {},
    });
  });

  it("dispatches streaming deltas, reasoning, completed items, turn completion, and auto-rejects server requests", () => {
    const writes: string[] = [];
    const st: CodexAppServerState = {
      child: { stdin: { writable: true, write: (s: string) => writes.push(s) } } as never,
      readyPromise: null,
      nextId: 1,
      stdoutBuf: "",
      stderrTail: "",
      pending: new Map(),
      threadListeners: new Map(),
      sessions: new Map(),
      idleTimer: null,
      envSignature: "",
    };

    const onChunk = vi.fn();
    const onThought = vi.fn();
    const onTurnStarted = vi.fn();
    const onAgentMessageCompleted = vi.fn();
    const onTurnCompleted = vi.fn();
    const onActivity = vi.fn();

    st.threadListeners.set("thr-1", {
      onChunk,
      onThought,
      onTurnStarted,
      onAgentMessageCompleted,
      onTurnCompleted,
      onActivity,
    });

    handleCodexRpcLine(
      st,
      JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-1", turn: { id: "turn-9" } } })
    );
    handleCodexRpcLine(
      st,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/reasoning/summaryTextDelta",
        params: { threadId: "thr-1", delta: "Thinking..." },
      })
    );
    handleCodexRpcLine(
      st,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: { threadId: "thr-1", delta: "Hello " },
      })
    );
    handleCodexRpcLine(
      st,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/completed",
        params: { threadId: "thr-1", item: { type: "agentMessage", text: "Hello world" } },
      })
    );
    handleCodexRpcLine(
      st,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "item/commandExecution/requestApproval",
        params: { threadId: "thr-1" },
      })
    );
    handleCodexRpcLine(
      st,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { threadId: "thr-1", turn: { status: "completed" } },
      })
    );

    expect(onTurnStarted).toHaveBeenCalledWith("turn-9");
    expect(onThought).toHaveBeenCalledWith("Thinking...");
    expect(onChunk).toHaveBeenCalledWith("Hello ");
    expect(onAgentMessageCompleted).toHaveBeenCalledWith("Hello world");
    expect(onTurnCompleted).toHaveBeenCalledWith("completed", undefined);
    expect(onActivity).toHaveBeenCalled();

    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0])).toEqual({
      jsonrpc: "2.0",
      id: 42,
      result: { decision: "decline" },
    });
  });

  it("invalidates warm Codex session for a rewound conversation", () => {
    const st = getCodexServerState();
    st.sessions.set("conv:codex-rewind-1", makeFakeSession("thr-rewind"));
    expect(invalidateCodexSessionForConversation("codex-rewind-1")).toBe(true);
    expect(invalidateCodexSessionForConversation("codex-rewind-1")).toBe(false);
  });
});

describe("Claude CLI stream-json bridge", () => {
  it("parses stream_event text_delta, assistant message, result, and errors", () => {
    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "stream_event",
          session_id: "sess-1",
          event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi!" } },
        })
      )
    ).toEqual({ sessionId: "sess-1", delta: "Hi!" });

    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "assistant",
          session_id: "sess-1",
          message: { content: [{ type: "text", text: "Full reply" }] },
        })
      )
    ).toEqual({ sessionId: "sess-1", finalResponse: "Full reply" });

    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "result",
          session_id: "sess-1",
          is_error: false,
          result: "Done.",
        })
      )
    ).toEqual({ sessionId: "sess-1", finalResponse: "Done." });

    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "result",
          session_id: "sess-1",
          is_error: true,
          error: "Auth expired",
        })
      )
    ).toEqual({ sessionId: "sess-1", error: "Auth expired" });

    expect(parseClaudeStreamJsonLine("non-json warning line")).toBeNull();
  });

  it("invalidates warm Claude session for a rewound conversation", () => {
    const g = globalThis as unknown as {
      __bitterClaudeSessions?: Map<string, ActiveAcpTurnSession>;
    };
    if (!g.__bitterClaudeSessions) g.__bitterClaudeSessions = new Map();
    g.__bitterClaudeSessions.set("conv:claude-rewind-1", makeFakeSession("sess-rewind"));
    expect(invalidateClaudeSessionForConversation("claude-rewind-1")).toBe(true);
    expect(invalidateClaudeSessionForConversation("claude-rewind-1")).toBe(false);
  });
});
