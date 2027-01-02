"use client";

export {
  SURFACE_ZONES,
  SURFACE_ZONE_IDS,
  DARK_QUICK_TONES,
  LIGHT_QUICK_TONES,
  normalizeHexColor,
  sanitizeSurfaceColors,
  hexToRgb,
  rgbToHex,
  rgbToHsv,
  hsvToRgb,
  shiftHexBrightness,
  type SurfaceZoneId,
  type SurfaceColorOverrides,
  type SurfaceZoneMeta,
  type RgbColor,
  type HsvColor,
} from "@/lib/appearance/color-math";
export {
  APPEARANCE_STORAGE_KEY,
  APPEARANCE_EVENT,
  BUILTIN_THEME_PRESETS,
  APP_FONT_PRESETS,
  DEFAULT_APPEARANCE,
  type AppearanceThemePreset,
  type AppFontPreset,
  type AppearanceSettings,
} from "@/lib/appearance/presets";
export {
  loadAppearanceSettings,
  saveAppearanceSettings,
  buildCustomThemePreset,
  resolveActiveThemePreset,
  resolveSurfaceDefaults,
  applySurfaceOverridesToRoot,
  toggleLightDarkAppearance,
  applyAppearanceToDocument,
} from "@/lib/appearance/apply";
