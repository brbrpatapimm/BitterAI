"use client";

import * as React from "react";
import { motion } from "motion/react";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { cn } from "@/lib/utils";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

import type { ReactNode } from "react";

const EDITOR_SPRING_SNAP = {
  type: "spring" as const,
  stiffness: 380,
  damping: 32,
  mass: 0.9,
};

const EDITOR_CLOSE_DURATION_MS = 165;

export type EditorPanelSizeMode = "compact" | "wide" | "browser";

interface WorkspacePanelsProps {
  settingsOpen: boolean;
  showSidebar: boolean;
  showEditor: boolean;
  wideEditor?: boolean;
  editorSizeMode?: EditorPanelSizeMode;
  sidebar: ReactNode;
  main: ReactNode;
  editor: ReactNode;
}

export function WorkspacePanels({
  settingsOpen,
  showSidebar,
  showEditor,
  wideEditor = false,
  editorSizeMode,
  sidebar,
  main,
  editor,
}: WorkspacePanelsProps) {
  const effectiveMode: EditorPanelSizeMode = editorSizeMode ?? (wideEditor ? "wide" : "compact");
  const [mountEditor, setMountEditor] = React.useState(showEditor);
  const [closingEditor, setClosingEditor] = React.useState(false);
  const editorPanelRef = React.useRef<ImperativePanelHandle | null>(null);

  React.useEffect(() => {
    if (showEditor) {
      setClosingEditor(false);
      setMountEditor(true);
      return;
    }
    if (!mountEditor) return;
    setClosingEditor(true);
    const timer = window.setTimeout(() => {
      setMountEditor(false);
      setClosingEditor(false);
    }, EDITOR_CLOSE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [showEditor, mountEditor]);

  const prevModeRef = React.useRef<EditorPanelSizeMode>(effectiveMode);
  const prevMountedRef = React.useRef<boolean>(mountEditor);

  // Antigravity-style auto-expand on tab mode transitions without clobbering manual drag-resize on sidebar toggles
  React.useEffect(() => {
    if (!mountEditor || closingEditor) {
      prevMountedRef.current = false;
      return;
    }
    const modeChanged = prevModeRef.current !== effectiveMode;
    const justMounted = !prevMountedRef.current;
    prevModeRef.current = effectiveMode;
    prevMountedRef.current = true;
    if (!modeChanged && !justMounted) return;

    const applyResize = () => {
      const panel = editorPanelRef.current;
      if (!panel) return false;
      try {
        const current = panel.getSize();
        const targetBrowserSize = showSidebar ? 40 : 46;
        if (effectiveMode === "browser" && (current < 36 || current > 48)) {
          panel.resize(targetBrowserSize);
        } else if (effectiveMode === "wide" && (current < 40 || current > 52)) {
          panel.resize(44);
        } else if (effectiveMode === "compact" && current > 24) {
          panel.resize(22);
        }
        return true;
      } catch {
        return false;
      }
    };

    if (!applyResize()) {
      const raf = window.requestAnimationFrame(() => {
        applyResize();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [effectiveMode, mountEditor, closingEditor, showSidebar]);

  const sidebarBudget = showSidebar ? 19 : 0;
  const defaultEditorSize =
    effectiveMode === "browser" ? (showSidebar ? 40 : 46) : effectiveMode === "wide" ? 44 : 22;
  const defaultMainSize = mountEditor
    ? Math.max(30, 100 - sidebarBudget - defaultEditorSize)
    : 100 - sidebarBudget;

  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-hidden bg-[var(--shell)] pb-2 pr-2",
        !showSidebar && "pl-2",
        settingsOpen && "hidden"
      )}
    >
      <ResizablePanelGroup
        id="bitter-workspace-panels"
        direction="horizontal"
        className="h-full"
      >
        {showSidebar && (
          <>
            <ResizablePanel
              id="bitter-panel-sidebar"
              order={1}
              defaultSize={19}
              minSize={15}
              maxSize={28}
              className="h-full min-h-0 overflow-hidden"
            >
              {sidebar}
            </ResizablePanel>
            <ResizableHandle
              id="bitter-handle-sidebar"
              className="w-px bg-transparent after:w-2.5 hover:bg-foreground/15"
            />
          </>
        )}

        <ResizablePanel
          id="bitter-panel-main"
          order={2}
          defaultSize={defaultMainSize}
          minSize={30}
          className="h-full min-h-0 overflow-hidden"
        >
          {main}
        </ResizablePanel>

        {mountEditor && (
          <>
            <ResizableHandle
              id="bitter-handle-editor"
              className="w-2.5 bg-transparent after:w-3 hover:bg-foreground/[0.08] rounded-full transition-colors"
            />
            <ResizablePanel
              ref={editorPanelRef}
              id="bitter-panel-editor"
              order={3}
              defaultSize={defaultEditorSize}
              minSize={20}
              maxSize={64}
              data-floating-card="true"
              className="h-full min-h-0 overflow-hidden"
            >
              <motion.div
                initial={{ opacity: 0, x: 24 }}
                animate={
                  closingEditor
                    ? {
                        opacity: 0,
                        x: 16,
                        transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
                      }
                    : {
                        opacity: 1,
                        x: 0,
                        transition: EDITOR_SPRING_SNAP,
                      }
                }
                style={{ willChange: "transform, opacity" }}
                className="h-full min-h-0"
              >
                {editor}
              </motion.div>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  );
}
