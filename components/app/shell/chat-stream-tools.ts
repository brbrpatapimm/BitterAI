import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import type { CommandRequest, FileProposal, ImagePreviewItem } from "@/lib/types";

import type { ChatStreamEffects, StreamRun, StreamEventHandler } from "./chat-stream-context";

export function createToolEvents(effects: ChatStreamEffects, run: StreamRun): Record<string, StreamEventHandler> {
  const { targetWorkspaceId, isViewingThisStream } = run;
  const { setActiveQuestion, setActiveProposalId, setShowEditor, setRightTab } = effects.presentation;
  const { updateConvStream } = effects.stream;
  const { loadWorkspaceFiles } = effects.workspace;
  const { setLocalCwd } = effects.desktop;
  const { setTerminalEntries } = effects.terminal;
  return {
    image_preview(payload) {
      const imgItem = payload as unknown as ImagePreviewItem;
      if (imgItem && typeof imgItem.dataUrl === "string") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, imgItem],
        }));
      }
    },
    visual_diff(payload) {
      const diffItem = payload as unknown as import("@/lib/types").VisualDiffItem;
      if (diffItem && typeof diffItem.beforeDataUrl === "string" && typeof diffItem.afterDataUrl === "string") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, diffItem],
        }));
      }
    },
    live_update(payload) {
      const liveItem = payload as unknown as import("@/lib/types").LiveUpdateItem;
      if (liveItem && typeof liveItem.text === "string" && liveItem.text.trim()) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: cur.tools.some((t) => t.id === liveItem.id)
            ? cur.tools
            : [...cur.tools, liveItem],
        }));
      }
    },
    ui_references(payload) {
      const uiItem = payload as unknown as import("@/lib/types").UiReferenceShowcaseItem;
      if (uiItem && Array.isArray(uiItem.options) && uiItem.options.length > 0) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, uiItem],
        }));
      }
    },
    virtual_browser_open(payload) {
      // Open right pane reliably even on the very first turn of a brand-new conversation
      if (isViewingThisStream() || run.resolvedConvId === null) {
        setShowEditor(true);
        setRightTab("browser");
      }
      if (typeof window !== "undefined" && payload && typeof payload === "object") {
        const url = typeof payload.url === "string" ? payload.url.trim() : "";
        const openNewTab = Boolean(payload.openNewTab);
        if (url) {
          const cmd = { url, openNewTab, at: Date.now() };
          (window as unknown as Record<string, unknown>).__bitterPendingVbCommand = cmd;
          window.dispatchEvent(new CustomEvent("bitter:vb-command", { detail: cmd }));
        }
      }
    },
    virtual_browser_activity(payload) {
      if (typeof window !== "undefined" && payload && typeof payload === "object") {
        window.dispatchEvent(new CustomEvent("bitter:vb-ai-activity", { detail: payload }));
      }
    },
    virtual_browser_item(payload) {
      const vbItem = payload as unknown as import("@/lib/types").VirtualBrowserToolItem;
      if (vbItem && vbItem.kind === "virtual_browser" && vbItem.id) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: cur.tools.some((t) => t.id === vbItem.id)
            ? cur.tools
            : [...cur.tools, vbItem],
        }));
      }
    },
    oauth_connection(payload) {
      const oauthItem = payload as unknown as import("@/lib/types").OAuthConnectionCardItem;
      if (oauthItem && oauthItem.kind === "oauth_connection" && oauthItem.resourceUrl) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: cur.tools.some(
            (t) =>
              t.id === oauthItem.id ||
              (t.kind === "oauth_connection" &&
                ((oauthItem.mcpServerId && t.mcpServerId === oauthItem.mcpServerId) ||
                  t.resourceUrl === oauthItem.resourceUrl))
          )
            ? cur.tools
            : [...cur.tools, oauthItem],
        }));
      }
    },
    skills_used(payload) {
      const skillsItem = payload as unknown as import("@/lib/types").SkillsUsedItem;
      if (skillsItem && Array.isArray(skillsItem.skills)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "skills_used"), skillsItem],
        }));
      }
    },
    session_memory_updated(payload) {
      if (typeof window === "undefined" || !payload || typeof payload !== "object") return;
      const ev = payload as Record<string, unknown>;
      if (typeof ev.conversationId !== "string" || !ev.conversationId.trim()) return;
      window.dispatchEvent(
        new CustomEvent("bitter:session_memory_updated", {
          detail: {
            conversationId: ev.conversationId,
            revision: typeof ev.revision === "number" ? ev.revision : 0,
            generation: typeof ev.generation === "number" ? ev.generation : 0,
            changedCount: typeof ev.changedCount === "number" ? ev.changedCount : 0,
          },
        })
      );
    },
    ask_user(payload) {
      const qItem = payload as unknown as import("@/lib/types").UserQuestionItem;
      if (qItem && Array.isArray(qItem.questions) && qItem.questions.length > 0) {
        if (isViewingThisStream()) {
          setActiveQuestion(qItem);
        }
        if (run.hadDesktopControlTool && isTauriDesktop()) {
          void invokeTauri("focus_main_window").catch(() => { });
        }
      }
    },
    clear_ask_user() {
      if (isViewingThisStream()) {
        setActiveQuestion(null);
      }
    },
    research_sources(payload) {
      const rItem = payload as unknown as import("@/lib/types").ResearchSourcesItem;
      if (rItem && Array.isArray(rItem.sources)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools, rItem],
        }));
      }
    },
    plan_approval(payload) {
      const pItem = payload as unknown as import("@/lib/types").PlanApprovalItem;
      if (pItem && pItem.kind === "plan_approval") {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "plan_approval"), pItem],
        }));
      }
    },
    follow_up_chips(payload) {
      const cItem = payload as unknown as import("@/lib/types").FollowUpSuggestionsItem;
      if (cItem && Array.isArray(cItem.chips)) {
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          tools: [...cur.tools.filter((t) => t.kind !== "follow_up_chips"), cItem],
        }));
      }
    },
    proposal(payload) {
      const prop = payload as unknown as FileProposal;
      updateConvStream(run.streamKey, (cur) => ({
        ...cur,
        tools: [...cur.tools, prop],
      }));
      if (isViewingThisStream() && prop.status === "pending") {
        setActiveProposalId(prop.id);
      }
      if (prop.status === "applied") {
        loadWorkspaceFiles(targetWorkspaceId).catch(() => { });
      } else if (isViewingThisStream() && prop.status === "pending") {
        setShowEditor(true);
        setRightTab("diff");
      }
    },
    command_request(payload) {
      const cmdPayload = payload as unknown as CommandRequest & { cwd?: string };
      updateConvStream(run.streamKey, (cur) => ({
        ...cur,
        tools: [...cur.tools, cmdPayload],
      }));
      if (cmdPayload.cwd && isViewingThisStream()) {
        setLocalCwd(cmdPayload.cwd);
      }
      if (cmdPayload.status === "executed" && isViewingThisStream()) {
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `${cmdPayload.id}_${Date.now()}`,
            command: cmdPayload.command,
            output: cmdPayload.output ?? "",
            exitCode: cmdPayload.exitCode ?? 0,
          },
        ]);
      }
    },
  };
}
