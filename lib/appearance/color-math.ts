export type SurfaceZoneId =
  | "topbar"
  | "sidebar"
  | "workspace"
  | "overview"
  | "composer"
  | "accent";

export type SurfaceColorOverrides = Partial<Record<SurfaceZoneId, string>>;

export interface SurfaceZoneMeta {
  id: SurfaceZoneId;
  label: string;
  shortLabel: string;
  description: string;
}

export const SURFACE_ZONES: readonly SurfaceZoneMeta[] = [
  {
    id: "topbar",
    label: "Top Bar",
    shortLabel: "Top Bar",
    description: "Window titlebar and outer shell frame",
  },
  {
    id: "sidebar",
    label: "Left Sidebar",
    shortLabel: "Sidebar",
    description: "Navigation and workspaces rail",
  },
  {
    id: "workspace",
    label: "Center Workspace",
    shortLabel: "Workspace",
    description: "Main chat and editor canvas",
  },
  {
    id: "overview",
    label: "Right Overview",
    shortLabel: "Overview",
    description: "Overview, files, terminal, and browser panel",
  },
  {
    id: "composer",
    label: "Composer & Cards",
    shortLabel: "Composer",
    description: "Message composer and raised surface cards",
  },
  {
    id: "accent",
    label: "Accent",
    shortLabel: "Accent",
    description: "Interactive highlights and focus ring",
  },
] as const;

export const SURFACE_ZONE_IDS: readonly SurfaceZoneId[] = SURFACE_ZONES.map((z) => z.id);

export const DARK_QUICK_TONES: readonly string[] = [
  "#0a0a0c",
  "#0f1012",
  "#141518",
  "#1a1b1f",
  "#111520",
  "#16131f",
  "#111917",
  "#1b1613",
];

export const LIGHT_QUICK_TONES: readonly string[] = [
  "#ffffff",
  "#fafbfd",
  "#f4f5f7",
  "#eceef2",
  "#f1f5fb",
  "#f6f3fa",
  "#f1f8f5",
  "#faf6f0",
];

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

const SHORT_HEX_RE = /^#([0-9a-f]{3})$/i;
const FULL_HEX_RE = /^#([0-9a-f]{6})$/i;

export function clampChannel(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(255, Math.max(0, Math.round(n)));
}

/**
 * Strictly validates and normalizes a CSS hex color to lowercase `#rrggbb`.
 * Returns null for any non-hex value so untrusted input can never inject CSS.
 */
export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (FULL_HEX_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const shortMatch = SHORT_HEX_RE.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

export function sanitizeSurfaceColors(raw: unknown): SurfaceColorOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: SurfaceColorOverrides = {};
  for (const id of SURFACE_ZONE_IDS) {
    const valid = normalizeHexColor(record[id]);
    if (valid) out[id] = valid;
  }
  return out;
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return { r: 17, g: 17, b: 20 };
  const num = Number.parseInt(normalized.slice(1), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((ch) => clampChannel(ch).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = clampChannel(r) / 255;
  const gn = clampChannel(g) / 255;
  const bn = clampChannel(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.min(1, Math.max(0, s));
  const vn = Math.min(1, Math.max(0, v));

  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  return {
    r: clampChannel((r + m) * 255),
    g: clampChannel((g + m) * 255),
    b: clampChannel((b + m) * 255),
  };
}

export function shiftHexBrightness(hex: string, delta: number): string {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHex(r + delta, g + delta, b + delta);
}

/** WCAG 2.x relative luminance in [0, 1] for adaptive surface text contrast. */
export function hexRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}
