import { WorkspaceTitlebar } from "@/components/app/shell/titlebar";
import { useVirtualBrowserBadge } from "@/components/app/virtual-browser/types";

import type { useAppUpdater } from "./use-app-updater";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useShellOverview } from "./use-shell-overview";

interface ShellTitlebarProps {
  isDesktop?: boolean;
  updater: Pick<ReturnType<typeof useAppUpdater>, "availableUpdate" | "applyingUpdate" | "handleRestartToUpdate">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspace">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowSidebar" | "showEditor" | "setShowEditor" | "rightTab" | "setRightTab" | "setCmdOpen" | "settingsOpen" | "setSettingsOpen" | "setSettingsTab">;
  overview: Pick<ReturnType<typeof useShellOverview>, "pendingProposalsCount">;
}

export function ShellTitlebar({
  isDesktop = false,
  updater,
  workspace,
  presentation,
  overview,
}: ShellTitlebarProps) {
  const { availableUpdate, applyingUpdate, handleRestartToUpdate } = updater;
  const { activeWorkspace } = workspace;
  const { setShowSidebar, showEditor, setShowEditor, rightTab, setRightTab, setCmdOpen, settingsOpen, setSettingsOpen, setSettingsTab } = presentation;
  const { pendingProposalsCount } = overview;
  const browserBadge = useVirtualBrowserBadge(isDesktop);

  const browserOpen = !settingsOpen && showEditor && rightTab === "browser";
  const editorOpen = !settingsOpen && showEditor && rightTab !== "overview" && rightTab !== "browser";

  return (
    <WorkspaceTitlebar
      workspaceName={activeWorkspace?.name}
      updateVersion={availableUpdate?.hasUpdate ? availableUpdate.latestVersion : undefined}
      applyingUpdate={applyingUpdate}
      settingsOpen={settingsOpen}
      editorOpen={editorOpen}
      browserOpen={browserOpen}
      browserBadge={browserBadge}
      hasPendingProposals={pendingProposalsCount > 0}
      onToggleSidebar={() => setShowSidebar((v) => !v)}
      onOpenSearch={() => setCmdOpen(true)}
      onToggleBrowser={() => {
        if (settingsOpen) {
          setSettingsOpen(false);
          setShowEditor(true);
          setRightTab("browser");
        } else if (showEditor && rightTab === "browser") {
          setShowEditor(false);
        } else {
          setShowEditor(true);
          setRightTab("browser");
        }
      }}
      onToggleEditor={() => {
        if (settingsOpen) {
          setSettingsOpen(false);
          setShowEditor(true);
          setRightTab("files");
        } else if (!showEditor) {
          setShowEditor(true);
          setRightTab("files");
        } else if (rightTab === "overview" || rightTab === "browser") {
          setRightTab("files");
        } else {
          setShowEditor(false);
        }
      }}
      onToggleSettings={() => {
        if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          setSettingsTab("appearance");
          setSettingsOpen(true);
        }
      }}
      onRestartToUpdate={handleRestartToUpdate}
    />
  );
}
