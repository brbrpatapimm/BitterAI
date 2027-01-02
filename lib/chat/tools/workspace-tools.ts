import { readOptionalNumber, readOptionalString, readTrimmedString, isOneOf } from "@/lib/chat/tools/arguments";
import { createAutomation } from "@/lib/automations-store";
import { getDevServerLogs, listDevServers, startDevServer, stopDevServer } from "@/lib/dev-server";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { createEngineeringTask, getEngineeringTask, listEngineeringTasks, listWorkflowRuns, VALID_TASK_PRIORITIES, VALID_WORKFLOW_PRESETS } from "@/lib/engineering-store";
import { enqueueWorkflowRun } from "@/lib/workflow-orchestrator";
import type { EngineeringTaskPriority, WorkflowPreset } from "@/lib/types";
import { readGlobalHabitsMarkdown } from "@/lib/habits-engine";
import { readProjectDocSection } from "@/lib/project-docs-index";
import { readSessionStateDoc } from "@/lib/session-state-doc";
import {
  deleteCustomSessionDoc,
  isLegacyCustomMemoryFileName,
  listCustomSessionDocs,
  readCustomSessionDoc,
  writeCustomSessionDoc,
} from "@/lib/session-docs";
import { isSessionMemoryEnabled, SESSION_MEMORY_DOC_ID } from "@/lib/session-memory/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

const EXPLICIT_SCHEDULE_INTENT_RE =
  /\b(?:schedule|scheduled|jadwalkan|jadwal|cron|automat(?:e|ion|isasi)|otomatisasi|routine|rutin|recurring|berkala|periodic|periodik|every\s+\d+\s*(?:m|min|minute|minutes|h|hr|hour|hours|d|day|days)|every\s+(?:minute|hour|day|morning|night|evening|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|setiap\s+(?:\d+\s*(?:menit|jam|hari)|menit|jam|hari|pagi|malam|minggu|senin|selasa|rabu|kamis|jumat|sabtu)|tiap\s+(?:\d+\s*(?:menit|jam|hari)|menit|jam|hari|pagi|malam|minggu)|hourly|daily|weekly|harian|mingguan|remind(?:er)?|ingatkan|monitor\s+terus|pantau\s+(?:terus|otomatis|berkala|rutin)|cek\s+(?:otomatis|berkala|rutin|tiap|setiap))\b/i;

const SCHEDULE_NEGATION_RE =
  /\b(?:jangan\s+(?:jadwalkan|bikin\s+jadwal|buat\s+jadwal|otomatis(?:asi)?|schedule)|do\s+not\s+schedule|don['’]t\s+schedule|no\s+(?:schedule|automation|cron))\b/i;

export function hasExplicitScheduleIntent(userMessage: string | undefined): boolean {
  const msg = (userMessage || "").trim();
  if (!msg) return false;
  if (SCHEDULE_NEGATION_RE.test(msg)) return false;
  return EXPLICIT_SCHEDULE_INTENT_RE.test(msg);
}

export function handleScheduleAutomation(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    chatMessages,
    call,
    canUseLocalFs,
    toolsUsed,
    send,
    toolTurn,
    message,
   } = context;
  const name = String(args.name ?? "Scheduled Routine").trim();
  const prompt = String(args.prompt ?? "").trim();
  const intervalMinutes = Number(args.interval_minutes ?? 60);
  if (!hasExplicitScheduleIntent(message)) {
    const errorMsg =
      "Blocked: the user did not ask to create a recurring background automation in this turn. Do NOT silently schedule background jobs. Ask the user for explicit approval first (e.g. via `ask_user`) if you want to propose a recurring check.";
    send("tool_call", {
      name: "schedule_automation",
      path: "blocked: user did not request scheduling",
      status: "blocked",
      blocked: true,
      error: errorMsg,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        policy: "explicit_schedule_consent",
        error: errorMsg,
      }),
    });
    return;
  }
  if (!prompt) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ ok: false, error: "prompt is required" }),
    });
  } else {
    const created = createAutomation({
      name,
      prompt,
      intervalMinutes,
      workspaceCwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
    });
    toolsUsed.push("schedule_automation");
    send("tool_call", {
      name: "schedule_automation",
      path: `${created.name} (every ${created.intervalMinutes}m)`,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: true,
        automation: created,
        message:
          "Scheduled routine created and saved. The user can inspect, run now, pause, or delete it anytime from the Automations tab in the left sidebar.",
      }),
    });
  }
}

export async function handleManageDevServer(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    chatMessages,
    call,
    toolsUsed,
    send,
    toolTurn,
   } = context;
  const action = String(args.action ?? "list");
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Local desktop mode is required to manage background dev servers.",
      }),
    });
  } else {
    toolsUsed.push("manage_dev_server");
    if (action === "start") {
      const cmd = String(args.command ?? "").trim();
      const port = readOptionalNumber(args.port);
      const readyUrl = readOptionalString(args.ready_url);
      const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 14_000;
      const startRes = await startDevServer({
        command: cmd,
        cwd: toolTurn.currentLocalCwd,
        port,
        readyUrl,
        waitMs,
      });
      send("tool_call", {
        name: "manage_dev_server",
        path: startRes.url || cmd,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(startRes),
      });
    } else if (action === "list") {
      const servers = listDevServers();
      send("tool_call", { name: "manage_dev_server", count: servers.length });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({ ok: true, servers }),
      });
    } else if (action === "logs" || action === "status") {
      const serverId = String(args.server_id ?? "").trim();
      const tailLines = typeof args.tail_lines === "number" ? args.tail_lines : 50;
      const logRes = getDevServerLogs(serverId, tailLines);
      send("tool_call", { name: "manage_dev_server", path: serverId });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(logRes),
      });
    } else if (action === "stop") {
      const serverId = String(args.server_id ?? "").trim();
      const stopRes = stopDevServer(serverId);
      send("tool_call", { name: "manage_dev_server", path: serverId });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(stopRes),
      });
    } else {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({ ok: false, error: `Unknown manage_dev_server action: ${action}` }),
      });
    }
  }
}

export function handleReadProjectDoc(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    activeConversationId,
    canUseLocalFs,
    send,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const rawDoc = String(args.doc ?? "AGENTS").toUpperCase();
  const section = readTrimmedString(args.section);
  let payload: Record<string, unknown>;
  if (rawDoc === "HABITS") {
    const md = readGlobalHabitsMarkdown();
    payload = md
      ? { ok: true, label: "~/.bitter-ai/HABITS.md", content: md.slice(0, 6000) }
      : { ok: false, error: "No global HABITS.md saved yet." };
  } else if (rawDoc === "SESSION") {
    const docText = activeConversationId
      ? readSessionStateDoc(activeConversationId)
      : "";
    payload = docText
      ? { ok: true, label: "SESSION.md", content: docText }
      : { ok: false, error: "No rolling SESSION.md recorded for this session yet." };
  } else if (
    isOneOf(rawDoc, ["AGENTS", "DESIGN", "ARCHITECTURE"])
  ) {
    payload = canUseLocalFs
      ? readProjectDocSection({ cwd: toolTurn.currentLocalCwd, doc: rawDoc, section })
      : { ok: false, error: "Project docs require local desktop mode." };
  } else {
    payload = { ok: false, error: `Unsupported doc kind: ${rawDoc}` };
  }
  send("tool_call", {
    name: "read_project_doc",
    path: section ? `${rawDoc}.md#${section}` : `${rawDoc}.md`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}

export function handleManageSessionDoc(context: ToolExecutionContext): ToolExecutionResult {
  const { args, activeConversationId, send, chatMessages, call, toolTurn } = context;
  if (!activeConversationId) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ ok: false, error: "No active conversationId for session docs." }),
    });
    return;
  }
  const action = String(args.action ?? "list").toLowerCase();
  const rawName = readTrimmedString(args.name);
  const content = typeof args.content === "string" ? args.content : "";
  let payload: Record<string, unknown>;
  if (action === "list") {
    const docs = listCustomSessionDocs(activeConversationId).map((d) => ({
      id: d.id,
      name: d.name,
      subtitle: d.subtitle,
      chars: d.content.length,
    }));
    payload = { ok: true, docs };
  } else if (action === "read") {
    payload = readCustomSessionDoc(activeConversationId, rawName ?? "");
  } else if (action === "write") {
    if (
      isSessionMemoryEnabled() &&
      rawName &&
      (rawName === SESSION_MEMORY_DOC_ID || isLegacyCustomMemoryFileName(rawName))
    ) {
      payload = { ok: false, error: "session:memory cannot be modified via manage_session_doc." };
    } else {
      payload = writeCustomSessionDoc(activeConversationId, rawName ?? "", content);
      if (payload.ok) toolTurn.hadSessionDocWrite = true;
    }
  } else if (action === "delete") {
    if (
      isSessionMemoryEnabled() &&
      rawName &&
      (rawName === SESSION_MEMORY_DOC_ID || isLegacyCustomMemoryFileName(rawName))
    ) {
      payload = { ok: false, error: "session:memory cannot be deleted via manage_session_doc." };
    } else {
      payload = deleteCustomSessionDoc(activeConversationId, rawName ?? "");
      if (payload.ok) toolTurn.hadSessionDocWrite = true;
    }
  } else {
    payload = { ok: false, error: `Unsupported action: ${action}` };
  }
  send("tool_call", {
    name: "manage_session_doc",
    path: rawName ? `${action}:${rawName}` : action,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}

export function handleManageEngineeringTasks(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    isLocalMode,
    workspaceId,
    activeConversationId,
    workspaceName,
    canUseLocalFs,
    effectivePreset,
    send,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const actionRaw = String(args.action ?? "list").toLowerCase();
  let payload: Record<string, unknown>;
  try {
    if (!isLocalMode || !isLocalDesktopRuntime()) {
      payload = {
        ok: false,
        error: "Agent Hub tasks & workflows require local desktop mode.",
      };
    } else if (actionRaw === "list") {
      const tasks = listEngineeringTasks(workspaceId || "default");
      payload = { ok: true, count: tasks.length, tasks: tasks.slice(0, 30) };
    } else if (actionRaw === "list_runs") {
      const runs = listWorkflowRuns(workspaceId || "default", undefined, 20);
      payload = {
        ok: true,
        count: runs.length,
        runs: runs.map((r) => ({
          id: r.id,
          title: r.title,
          preset: r.preset,
          status: r.status,
          currentStage: r.currentStage,
          verifyStatus: r.verifyStatus,
          changedFiles: r.changedFiles,
          findingsCount: r.reviewFindings.length,
        })),
      };
    } else if (actionRaw === "create_task") {
      const createTask = () => {
        const title = String(args.title ?? "").trim();
        if (!title) {
          return { ok: false, error: "title is required for create_task." };
        } else {
          const priority = VALID_TASK_PRIORITIES.has(args.priority as EngineeringTaskPriority)
            ? (args.priority as EngineeringTaskPriority)
            : "p1";
          const preset = VALID_WORKFLOW_PRESETS.has(args.preset as WorkflowPreset)
            ? (args.preset as WorkflowPreset)
            : "build_review_verify";
          const created = createEngineeringTask({
            workspaceId: workspaceId || "default",
            title,
            description: String(args.description ?? "").trim(),
            priority,
            workflowPreset: preset,
            linkedConversationId: activeConversationId ?? null,
          });
          return { ok: true, task: created };
        }
      };
      payload = createTask();
    } else if (actionRaw === "run_workflow") {
      const startWorkflow = () => {
        const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
        const task = taskId ? getEngineeringTask(taskId) : null;
        const promptText = String(
          args.description ??
            (task ? `${task.title}${task.description ? `\n\n${task.description}` : ""}` : args.title ?? "")
        ).trim();
        if (!promptText) {
          return { ok: false, error: "Provide task_id or description/title to run workflow." };
        } else {
          const preset = VALID_WORKFLOW_PRESETS.has(args.preset as WorkflowPreset)
            ? (args.preset as WorkflowPreset)
            : task?.workflowPreset ?? "build_review_verify";
          const run = enqueueWorkflowRun({
            taskId: task?.id ?? null,
            workspaceId: workspaceId || "default",
            workspaceName: workspaceName || "Workspace",
            workspaceCwd: canUseLocalFs ? toolTurn.currentLocalCwd : null,
            title: String(args.title ?? task?.title ?? promptText.slice(0, 90)),
            prompt: promptText,
            preset,
            autonomy: "semi_auto",
            model: effectivePreset || null,
          });
          return {
            ok: true,
            run: {
              id: run.id,
              title: run.title,
              preset: run.preset,
              status: run.status,
              autonomy: run.autonomy,
            },
            note: "Workflow started in Agent Hub (semi-auto: stops at Approve & Merge gate).",
          };
        }
      };
      payload = startWorkflow();
    } else {
      payload = { ok: false, error: `Unsupported manage_engineering_tasks action: ${actionRaw}` };
    }
  } catch (hubErr) {
    payload = {
      ok: false,
      error: hubErr instanceof Error ? hubErr.message : "Agent Hub operation failed.",
    };
  }
  send("tool_call", {
    name: "manage_engineering_tasks",
    path: `Agent Hub (${actionRaw})`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}
