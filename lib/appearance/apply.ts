"use client";

import {
  hexRelativeLuminance,
  normalizeHexColor,
  sanitizeSurfaceColors,
  shiftHexBrightness,
  type SurfaceColorOverrides,
  type SurfaceZoneId,
} from "@/lib/appearance/color-math";
import {
  APPEARANCE_EVENT,
  APPEARANCE_STORAGE_KEY,
  APP_FONT_PRESETS,
  BUILTIN_THEME_PRESETS,
  DEFAULT_APPEARANCE,
  type AppearanceSettings,
  type AppearanceThemePreset,
} from "@/lib/appearance/presets";

const SAFE_CSS_COLOR_RE =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{6})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;

function sanitizeCssColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeCustomThemePreset(raw: unknown): AppearanceThemePreset | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim().slice(0, 64) : null;
  const name = typeof item.name === "string" && item.name.trim().length > 0 ? item.name.trim().slice(0, 28) : "Custom";
  const mode = item.mode === "light" ? "light" : "dark";
  const varsObj = item.vars && typeof item.vars === "object" && !Array.isArray(item.vars)
    ? (item.vars as Record<string, unknown>)
    : null;
  if (!id || !varsObj) return null;

  const isDark = mode === "dark";
  const bg = sanitizeCssColor(varsObj.background, isDark ? "#0f1010" : "#fafafa");
  const surface = sanitizeCssColor(varsObj.card, isDark ? "#151718" : "#ffffff");
  const accent = sanitizeCssColor(varsObj.primary, isDark ? "#ececf0" : "#171717");
  const fg = sanitizeCssColor(varsObj.foreground, isDark ? "#ececf0" : "#171717");
  const rawSwatches = Array.isArray(item.swatches) ? item.swatches : [];
  const savedSurfaces = sanitizeSurfaceColors(item.surfaceColors as SurfaceColorOverrides | undefined);

  return {
    id,
    name,
    mode,
    isCustom: true,
    ...(Object.keys(savedSurfaces).length > 0 ? { surfaceColors: savedSurfaces } : {}),
    swatches: [
      sanitizeCssColor(rawSwatches[0], bg),
      sanitizeCssColor(rawSwatches[1], surface),
      sanitizeCssColor(rawSwatches[2], accent),
      sanitizeCssColor(rawSwatches[3], fg),
    ],
    vars: {
      background: bg,
      card: surface,
      sidebar: sanitizeCssColor(varsObj.sidebar, bg),
      secondary: sanitizeCssColor(varsObj.secondary, surface),
      muted: sanitizeCssColor(varsObj.muted, surface),
      accent: sanitizeCssColor(varsObj.accent, surface),
      primary: accent,
      primaryForeground: sanitizeCssColor(varsObj.primaryForeground, isDark ? "#0d0d0f" : "#ffffff"),
      foreground: fg,
      textSecondary: sanitizeCssColor(
        varsObj.textSecondary,
        isDark ? "rgba(237, 237, 237, 0.72)" : "rgba(23, 23, 23, 0.68)"
      ),
      mutedForeground: sanitizeCssColor(
        varsObj.mutedForeground,
        isDark ? "rgba(237, 237, 237, 0.56)" : "rgba(23, 23, 23, 0.52)"
      ),
      border: sanitizeCssColor(
        varsObj.border,
        isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)"
      ),
      ring: sanitizeCssColor(varsObj.ring, accent),
    },
  };
}

export function loadAppearanceSettings(): AppearanceSettings {
  if (typeof window === "undefined") return DEFAULT_APPEARANCE;
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    const customThemes = Array.isArray(parsed.customThemes)
      ? parsed.customThemes
          .map(sanitizeCustomThemePreset)
          .filter((t): t is AppearanceThemePreset => t !== null)
      : [];
    return {
      themeId: typeof parsed.themeId === "string" ? parsed.themeId : "dark",
      interfaceGrid: Boolean(parsed.interfaceGrid),
      fontId: typeof parsed.fontId === "string" ? parsed.fontId : "inter",
      customThemes,
      surfaceColors: sanitizeSurfaceColors(parsed.surfaceColors),
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearanceSettings(next: AppearanceSettings): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: AppearanceSettings = {
      ...next,
      surfaceColors: sanitizeSurfaceColors(next.surfaceColors),
    };
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(normalized));
    window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: normalized }));
  } catch {
    // Ignore storage quota issues
  }
}

export function buildCustomThemePreset(input: {
  name: string;
  mode: "dark" | "light";
  background: string;
  surface: string;
  sidebar?: string;
  topbar?: string;
  overview?: string;
  accent: string;
  text: string;
}): AppearanceThemePreset {
  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = `custom-${slug || "theme"}-${Date.now().toString(36).slice(-4)}`;
  const isDark = input.mode === "dark";
  const background = normalizeHexColor(input.background) ?? (isDark ? "#0f1010" : "#fafafa");
  const surface = normalizeHexColor(input.surface) ?? (isDark ? "#151718" : "#ffffff");
  const sidebar = normalizeHexColor(input.sidebar) ?? background;
  const topbar = normalizeHexColor(input.topbar);
  const overview = normalizeHexColor(input.overview);
  const accent = normalizeHexColor(input.accent) ?? (isDark ? "#ececf0" : "#171717");
  const text = normalizeHexColor(input.text) ?? (isDark ? "#ececf0" : "#171717");
  const presetSurfaces: SurfaceColorOverrides = {};
  if (topbar) presetSurfaces.topbar = topbar;
  if (overview) presetSurfaces.overview = overview;
  if (input.sidebar && normalizeHexColor(input.sidebar)) presetSurfaces.sidebar = sidebar;
  return {
    id,
    name: input.name.trim().slice(0, 28) || "Custom",
    mode: input.mode,
    isCustom: true,
    ...(Object.keys(presetSurfaces).length > 0 ? { surfaceColors: presetSurfaces } : {}),
    swatches: [background, sidebar, surface, accent],
    vars: {
      background,
      card: surface,
      sidebar,
      secondary: surface,
      muted: surface,
      accent: surface,
      primary: accent,
      primaryForeground: isDark ? "#0d0d0f" : "#ffffff",
      foreground: text,
      textSecondary: isDark ? "rgba(237, 237, 237, 0.72)" : "rgba(23, 23, 23, 0.68)",
      mutedForeground: isDark ? "rgba(237, 237, 237, 0.56)" : "rgba(23, 23, 23, 0.52)",
      border: isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)",
      ring: accent,
    },
  };
}

const CSS_VAR_KEYS: Array<keyof AppearanceThemePreset["vars"]> = [
  "background", "card", "sidebar", "secondary", "muted", "accent",
  "primary", "primaryForeground", "foreground", "textSecondary",
  "mutedForeground", "border", "ring",
];

const SIDEBAR_TEXT_VARS = [
  "--sidebar-nav-fg",
  "--sidebar-nav-icon",
  "--sidebar-section-fg",
  "--sidebar-folder-fg",
  "--sidebar-folder-active-fg",
  "--sidebar-folder-icon",
  "--sidebar-convo-fg",
  "--sidebar-meta-fg",
  "--sidebar-active-bg",
  "--sidebar-hover-bg",
] as const;

const EXTRA_SURFACE_VARS = [
  "--shell",
  "--popover",
  "--surface",
  "--canvas",
  "--glass-bg",
  "--action-accent",
  "--action-accent-hover",
  "--sidebar-accent",
  "--sidebar-border",
  "--card-foreground",
  "--popover-foreground",
  "--sidebar-foreground",
  ...SIDEBAR_TEXT_VARS,
] as const;

function toCssVarName(k: keyof AppearanceThemePreset["vars"]): string {
  return `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
}

export function resolveActiveThemePreset(settings: AppearanceSettings): AppearanceThemePreset {
  const allThemes = [...BUILTIN_THEME_PRESETS, ...settings.customThemes];
  return allThemes.find((t) => t.id === settings.themeId) ?? BUILTIN_THEME_PRESETS[0];
}

export function resolveSurfaceDefaults(
  active: AppearanceThemePreset
): Record<SurfaceZoneId, string> {
  if (active.id === "dark") {
    return {
      topbar: "#131415",
      sidebar: "#131415",
      workspace: "#0f1010",
      overview: "#151618",
      composer: "#151718",
      accent: "#007aff",
    };
  }
  if (active.id === "light") {
    return {
      topbar: "#f4f6f9",
      sidebar: "#f4f6f9",
      workspace: "#fafbfd",
      overview: "#ffffff",
      composer: "#ffffff",
      accent: "#0066d6",
    };
  }
  const presetSurfaces = sanitizeSurfaceColors(active.surfaceColors);
  return {
    topbar: presetSurfaces.topbar ?? normalizeHexColor(active.vars.sidebar) ?? "#131415",
    sidebar: presetSurfaces.sidebar ?? normalizeHexColor(active.vars.sidebar) ?? "#131415",
    workspace: presetSurfaces.workspace ?? normalizeHexColor(active.vars.background) ?? "#0f1010",
    overview: presetSurfaces.overview ?? normalizeHexColor(active.vars.card) ?? "#151618",
    composer: presetSurfaces.composer ?? normalizeHexColor(active.vars.card) ?? "#151718",
    accent: presetSurfaces.accent ?? normalizeHexColor(active.vars.primary) ?? "#007aff",
  };
}

export function applySurfaceOverridesToRoot(
  root: HTMLElement,
  overrides: SurfaceColorOverrides | undefined,
  active: AppearanceThemePreset
): void {
  const clean: SurfaceColorOverrides = {
    ...sanitizeSurfaceColors(active.surfaceColors),
    ...sanitizeSurfaceColors(overrides),
  };
  const isDefaultTheme = active.id === "dark" || active.id === "light";

  const setOrRestore = (cssVar: string, hex: string | undefined, themeFallback: string | null) => {
    if (hex) {
      root.style.setProperty(cssVar, hex);
    } else if (themeFallback !== null) {
      root.style.setProperty(cssVar, themeFallback);
    } else {
      root.style.removeProperty(cssVar);
    }
  };

  setOrRestore("--shell", clean.topbar, isDefaultTheme ? null : active.vars.sidebar);
  setOrRestore("--sidebar", clean.sidebar, isDefaultTheme ? null : active.vars.sidebar);
  setOrRestore("--background", clean.workspace, isDefaultTheme ? null : active.vars.background);
  setOrRestore("--canvas", clean.workspace, isDefaultTheme ? null : active.vars.background);
  setOrRestore("--glass-bg", clean.overview, isDefaultTheme ? null : active.vars.card);
  setOrRestore("--card", clean.composer, isDefaultTheme ? null : active.vars.card);
  setOrRestore("--surface", clean.composer, isDefaultTheme ? null : active.vars.card);

  // Adaptive sidebar typography & pill contrast if the user paints a light sidebar in dark mode (or vice versa)
  if (clean.sidebar) {
    const isBrightSidebar = hexRelativeLuminance(clean.sidebar) > 0.42;
    if (isBrightSidebar && active.mode === "dark") {
      root.style.setProperty("--sidebar-nav-fg", "#18181b");
      root.style.setProperty("--sidebar-nav-icon", "#4a4c54");
      root.style.setProperty("--sidebar-section-fg", "#565860");
      root.style.setProperty("--sidebar-folder-fg", "#52545c");
      root.style.setProperty("--sidebar-folder-active-fg", "#27272a");
      root.style.setProperty("--sidebar-folder-icon", "#585a62");
      root.style.setProperty("--sidebar-convo-fg", "#32343a");
      root.style.setProperty("--sidebar-meta-fg", "#585a62");
      root.style.setProperty("--sidebar-active-bg", "rgba(0, 0, 0, 0.08)");
      root.style.setProperty("--sidebar-hover-bg", "rgba(0, 0, 0, 0.05)");
    } else if (!isBrightSidebar && active.mode === "light") {
      root.style.setProperty("--sidebar-nav-fg", "#cccccc");
      root.style.setProperty("--sidebar-nav-icon", "#9d9d9d");
      root.style.setProperty("--sidebar-section-fg", "#7b7b7b");
      root.style.setProperty("--sidebar-folder-fg", "#7b7b7b");
      root.style.setProperty("--sidebar-folder-active-fg", "#a3a3a3");
      root.style.setProperty("--sidebar-folder-icon", "#787878");
      root.style.setProperty("--sidebar-convo-fg", "#9d9d9d");
      root.style.setProperty("--sidebar-meta-fg", "#7b7b7b");
      root.style.setProperty("--sidebar-active-bg", "rgba(255, 255, 255, 0.1)");
      root.style.setProperty("--sidebar-hover-bg", "rgba(255, 255, 255, 0.055)");
    } else {
      for (const v of SIDEBAR_TEXT_VARS) root.style.removeProperty(v);
    }
  } else {
    for (const v of SIDEBAR_TEXT_VARS) root.style.removeProperty(v);
  }

  if (clean.accent) {
    root.style.setProperty("--action-accent", clean.accent);
    root.style.setProperty(
      "--action-accent-hover",
      shiftHexBrightness(clean.accent, active.mode === "dark" ? -16 : -14)
    );
    root.style.setProperty("--ring", clean.accent);
  } else {
    root.style.removeProperty("--action-accent");
    root.style.removeProperty("--action-accent-hover");
    setOrRestore("--ring", undefined, isDefaultTheme ? null : active.vars.ring);
  }
}

export function toggleLightDarkAppearance(
  setNextTheme?: (mode: string) => void
): AppearanceSettings {
  const cur = loadAppearanceSettings();
  const active = resolveActiveThemePreset(cur);
  const next: AppearanceSettings = {
    ...cur,
    themeId: active.mode === "dark" ? "light" : "dark",
    surfaceColors: {},
  };
  saveAppearanceSettings(next);
  applyAppearanceToDocument(next, setNextTheme);
  return next;
}

export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  setNextTheme?: (mode: string) => void
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const active = resolveActiveThemePreset(settings);

  root.classList.toggle("dark", active.mode === "dark");
  root.classList.toggle("light", active.mode === "light");
  root.style.colorScheme = active.mode;
  if (setNextTheme) setNextTheme(active.mode);

  if (active.id === "dark" || active.id === "light") {
    for (const k of CSS_VAR_KEYS) root.style.removeProperty(toCssVarName(k));
    for (const extra of EXTRA_SURFACE_VARS) {
      root.style.removeProperty(extra);
    }
  } else {
    for (const k of CSS_VAR_KEYS) root.style.setProperty(toCssVarName(k), active.vars[k]);
    root.style.setProperty("--shell", active.vars.sidebar);
    root.style.setProperty("--popover", active.vars.card);
    root.style.setProperty("--surface", active.vars.card);
    root.style.setProperty("--canvas", active.vars.background);
    root.style.setProperty("--glass-bg", active.vars.card);
    root.style.setProperty("--sidebar-accent", active.vars.secondary);
    root.style.setProperty("--sidebar-border", active.vars.border);
    root.style.setProperty("--card-foreground", active.vars.foreground);
    root.style.setProperty("--popover-foreground", active.vars.foreground);
    root.style.setProperty("--sidebar-foreground", active.vars.foreground);
  }

  applySurfaceOverridesToRoot(root, settings.surfaceColors, active);

  if (settings.interfaceGrid) root.setAttribute("data-bitter-grid", "true");
  else root.removeAttribute("data-bitter-grid");

  const font = APP_FONT_PRESETS.find((f) => f.id === settings.fontId) ?? APP_FONT_PRESETS[0];
  root.style.setProperty("--font-sans", font.stack);
  document.body.style.fontFamily = font.stack;
}
