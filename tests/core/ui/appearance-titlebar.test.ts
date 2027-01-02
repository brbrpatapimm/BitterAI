import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("light-mode-and-top-right-titlebar: ThemeToggle persists appearance, WorkspaceShell boot hydrate once, no drag-region steal", async () => {
  const appStoreSrc =
    fs.readFileSync(path.resolve(root, "lib/appearance-store.ts"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "lib/appearance/apply.ts"), "utf8");
  const themeToggleSrc = fs.readFileSync(path.resolve(root, "components/theme-toggle.tsx"), "utf8");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/workspace-shell.tsx"), "utf8");
  const titlebarSrc = fs.readFileSync(path.resolve(root, "components/app/shell/titlebar.tsx"), "utf8");
  const modelPreferencesSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-models-and-preferences.ts"), "utf8");
  const shortcutsSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-shell-keybinds.ts"), "utf8");
  const shellTitlebarSrc = fs.readFileSync(path.resolve(root, "components/app/shell/shell-titlebar.tsx"), "utf8");
  const settingsAppearanceSrc = fs.readFileSync(path.resolve(root, "components/app/settings/use-appearance-settings.ts"), "utf8");

  assert.ok(
    appStoreSrc.includes("export function toggleLightDarkAppearance(") &&
    appStoreSrc.includes('root.classList.toggle("dark", active.mode === "dark")') &&
    appStoreSrc.includes("root.style.colorScheme = active.mode"),
    "appearance-store must atomically toggle dark class, colorScheme & expose toggleLightDarkAppearance"
  );
  assert.ok(
    themeToggleSrc.includes("toggleLightDarkAppearance(setTheme)") &&
    themeToggleSrc.includes("APPEARANCE_EVENT") &&
    !themeToggleSrc.includes('onClick={() => setTheme('),
    "ThemeToggle must use toggleLightDarkAppearance and listen to APPEARANCE_EVENT"
  );
  assert.ok(
    modelPreferencesSrc.includes("appearanceHydratedRef") &&
    shortcutsSrc.includes("toggleLightDarkAppearance(setTheme)") &&
    shellSrc.includes("useModelsAndPreferences(") &&
    shellSrc.includes("useShellKeybinds(") &&
    shellSrc.includes("<ShellTitlebar") &&
    shellTitlebarSrc.includes("<WorkspaceTitlebar") &&
    titlebarSrc.includes('data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1"'),
    "WorkspaceShell must hydrate appearance once (no [setTheme] snap-back) and protect top-right controls from Tauri drag region"
  );
  assert.ok(
    settingsAppearanceSrc.includes("APPEARANCE_EVENT") &&
    settingsAppearanceSrc.includes("appearanceRef.current = next"),
    "SettingsDialog must sync with APPEARANCE_EVENT and update appearance outside React setState updater"
  );
});

test("appearance-surface-popover-and-antigravity-sidebar: hex sanitization, surface RGB CSS vars, Ref 03 popover, Antigravity sidebar palette", async () => {
  const {
    normalizeHexColor,
    sanitizeSurfaceColors,
    hexToRgb,
    rgbToHex,
    rgbToHsv,
    hsvToRgb,
    hexRelativeLuminance,
  } = await import("@/lib/appearance/color-math");

  // Strict hex sanitization blocks CSS injection and accepts valid 3/6 hex
  assert.equal(normalizeHexColor("#ABC"), "#aabbcc");
  assert.equal(normalizeHexColor(" #0e1014 "), "#0e1014");
  assert.equal(normalizeHexColor("red; background: url(evil)"), null);
  assert.equal(normalizeHexColor("#12345"), null);
  assert.equal(normalizeHexColor(null), null);

  const sanitized = sanitizeSurfaceColors({
    topbar: "#111214",
    sidebar: "#0c0d10",
    workspace: "expression(alert(1))",
    overview: "#16181c",
    unknownZone: "#ffffff",
  });
  assert.deepEqual(sanitized, {
    topbar: "#111214",
    sidebar: "#0c0d10",
    overview: "#16181c",
  });

  // RGB <-> HSV roundtrip integrity
  const rgb = hexToRgb("#3b82f6");
  assert.deepEqual(rgb, { r: 59, g: 130, b: 246 });
  assert.equal(rgbToHex(rgb.r, rgb.g, rgb.b), "#3b82f6");
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
  const back = hsvToRgb(hsv.h, hsv.s, hsv.v);
  assert.ok(Math.abs(back.r - rgb.r) <= 2 && Math.abs(back.g - rgb.g) <= 2 && Math.abs(back.b - rgb.b) <= 2);

  // Relative luminance check for adaptive sidebar contrast
  assert.ok(hexRelativeLuminance("#0a0a0c") < 0.05);
  assert.ok(hexRelativeLuminance("#f5f5f7") > 0.85);

  // Ref 03 Anchored Floating Popover wiring in AppearanceTab
  const appearanceTabSrc = fs.readFileSync(
    path.resolve(root, "components/app/settings/appearance-tab.tsx"),
    "utf8"
  );
  const popoverSrc = fs.readFileSync(
    path.resolve(root, "components/app/settings/surface-palette-popover.tsx"),
    "utf8"
  );
  const pickerSrc = fs.readFileSync(
    path.resolve(root, "components/app/settings/surface-color-picker.tsx"),
    "utf8"
  );
  assert.ok(
    appearanceTabSrc.includes("<SurfacePalettePopover") &&
    popoverSrc.includes("<PopoverTrigger") &&
    popoverSrc.includes("<PopoverContent") &&
    popoverSrc.includes("Edit palette") &&
    popoverSrc.includes("<SurfaceColorPickerPanel") &&
    pickerSrc.includes("bitter-rgb-slider"),
    "AppearanceTab must render Ref 03 Anchored Floating Popover with Edit palette trigger and RGB studio"
  );

  // Antigravity sidebar monochrome font color ramp in globals.css & sidebar components
  const globalsCss = fs.readFileSync(path.resolve(root, "app/globals.css"), "utf8");
  const sidebarSrc = fs.readFileSync(path.resolve(root, "components/app/sidebar.tsx"), "utf8");
  const treeSrc = fs.readFileSync(path.resolve(root, "components/app/sidebar/workspace-tree.tsx"), "utf8");
  assert.ok(
    globalsCss.includes("--sidebar-nav-fg: #cccccc;") &&
    globalsCss.includes("--sidebar-convo-fg: #9d9d9d;") &&
    globalsCss.includes("--sidebar-folder-fg: #7b7b7b;") &&
    globalsCss.includes("--sidebar-active-bg:") &&
    globalsCss.includes("--sidebar-hover-bg:") &&
    globalsCss.includes(".bitter-rgb-slider") &&
    sidebarSrc.includes("--sidebar-nav-fg") &&
    sidebarSrc.includes("--sidebar-section-fg") &&
    sidebarSrc.includes("--sidebar-active-bg") &&
    treeSrc.includes("--sidebar-folder-fg") &&
    treeSrc.includes("--sidebar-convo-fg"),
    "Sidebar must implement the Antigravity 3-tier monochrome font color hierarchy with adaptive active/hover pills"
  );
});
