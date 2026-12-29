import path from "node:path";

export const SUPPORTED_BROWSER_IDS = [
  "brave",
  "chrome",
  "edge",
  "opera",
  "opera-gx",
  "vivaldi",
  "arc",
  "chromium",
] as const;

export type BrowserId = (typeof SUPPORTED_BROWSER_IDS)[number];

export interface BrowserSkin {
  id: BrowserId | "isolated";
  name: string;
  tabStripBg: string;
  toolbarBg: string;
  activeTabBg: string;
  urlBarBg: string;
  borderColor: string;
  accentColor: string;
}

export interface BrowserSpec {
  id: BrowserId;
  name: string;
  cdpPort: number;
  processName: string;
  imageNames: string[];
  candidates: () => string[];
  skin: BrowserSkin;
}

function getWinEnvPaths() {
  return {
    localAppData: process.env.LOCALAPPDATA || "",
    programFiles: process.env.PROGRAMFILES || "C:\\Program Files",
    programFilesX86: process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)",
  };
}

export const ISOLATED_BROWSER_SKIN: BrowserSkin = {
  id: "isolated",
  name: "Bitter Browser",
  tabStripBg: "#1a1b1e",
  toolbarBg: "#242529",
  activeTabBg: "#242529",
  urlBarBg: "#17181b",
  borderColor: "rgba(255, 255, 255, 0.08)",
  accentColor: "#60a5fa",
};

export const BROWSER_SPECS: readonly BrowserSpec[] = [
  {
    id: "brave",
    name: "Brave",
    cdpPort: 9222,
    processName: "brave",
    imageNames: ["brave.exe"],
    candidates: () => {
      const { localAppData, programFiles, programFilesX86 } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"];
      }
      if (process.platform === "linux") {
        return ["/usr/bin/brave-browser", "/usr/bin/brave"];
      }
      return [
        path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        path.join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      ];
    },
    skin: {
      id: "brave",
      name: "Brave",
      tabStripBg: "#1b1d24",
      toolbarBg: "#282b36",
      activeTabBg: "#282b36",
      urlBarBg: "#1d2028",
      borderColor: "rgba(255, 255, 255, 0.085)",
      accentColor: "#fb542b",
    },
  },
  {
    id: "chrome",
    name: "Google Chrome",
    cdpPort: 9223,
    processName: "chrome",
    imageNames: ["chrome.exe"],
    candidates: () => {
      const { localAppData, programFiles, programFilesX86 } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
      }
      if (process.platform === "linux") {
        return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
      }
      return [
        path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      ];
    },
    skin: {
      id: "chrome",
      name: "Google Chrome",
      tabStripBg: "#202124",
      toolbarBg: "#35363a",
      activeTabBg: "#35363a",
      urlBarBg: "#202124",
      borderColor: "rgba(255, 255, 255, 0.085)",
      accentColor: "#8ab4f8",
    },
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    cdpPort: 9224,
    processName: "msedge",
    imageNames: ["msedge.exe"],
    candidates: () => {
      const { programFiles, programFilesX86 } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
      }
      if (process.platform === "linux") {
        return ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"];
      }
      return [
        path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      ];
    },
    skin: {
      id: "edge",
      name: "Microsoft Edge",
      tabStripBg: "#1f1f1f",
      toolbarBg: "#333333",
      activeTabBg: "#333333",
      urlBarBg: "#242424",
      borderColor: "rgba(255, 255, 255, 0.085)",
      accentColor: "#0078d4",
    },
  },
  {
    id: "opera",
    name: "Opera",
    cdpPort: 9225,
    processName: "opera",
    imageNames: ["opera.exe"],
    candidates: () => {
      const { localAppData, programFiles } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Opera.app/Contents/MacOS/Opera"];
      }
      if (process.platform === "linux") {
        return ["/usr/bin/opera"];
      }
      return [
        path.join(localAppData, "Programs", "Opera", "opera.exe"),
        path.join(programFiles, "Opera", "opera.exe"),
      ];
    },
    skin: {
      id: "opera",
      name: "Opera",
      tabStripBg: "#18181f",
      toolbarBg: "#23232e",
      activeTabBg: "#23232e",
      urlBarBg: "#17171d",
      borderColor: "rgba(255, 255, 255, 0.08)",
      accentColor: "#ff1b2d",
    },
  },
  {
    id: "opera-gx",
    name: "Opera GX",
    cdpPort: 9226,
    processName: "opera",
    imageNames: ["opera.exe"],
    candidates: () => {
      const { localAppData, programFiles } = getWinEnvPaths();
      if (process.platform !== "win32") return [];
      return [
        path.join(localAppData, "Programs", "Opera GX", "opera.exe"),
        path.join(programFiles, "Opera GX", "opera.exe"),
      ];
    },
    skin: {
      id: "opera-gx",
      name: "Opera GX",
      tabStripBg: "#16151c",
      toolbarBg: "#211f2b",
      activeTabBg: "#211f2b",
      urlBarBg: "#15141a",
      borderColor: "rgba(255, 255, 255, 0.08)",
      accentColor: "#fa1e4e",
    },
  },
  {
    id: "vivaldi",
    name: "Vivaldi",
    cdpPort: 9227,
    processName: "vivaldi",
    imageNames: ["vivaldi.exe"],
    candidates: () => {
      const { localAppData, programFiles } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"];
      }
      if (process.platform === "linux") {
        return ["/usr/bin/vivaldi", "/usr/bin/vivaldi-stable"];
      }
      return [
        path.join(localAppData, "Vivaldi", "Application", "vivaldi.exe"),
        path.join(programFiles, "Vivaldi", "Application", "vivaldi.exe"),
      ];
    },
    skin: {
      id: "vivaldi",
      name: "Vivaldi",
      tabStripBg: "#1d1d22",
      toolbarBg: "#2a2a31",
      activeTabBg: "#2a2a31",
      urlBarBg: "#1c1c21",
      borderColor: "rgba(255, 255, 255, 0.08)",
      accentColor: "#ef3939",
    },
  },
  {
    id: "arc",
    name: "Arc",
    cdpPort: 9228,
    processName: "Arc",
    imageNames: ["arc.exe"],
    candidates: () => {
      const { localAppData } = getWinEnvPaths();
      if (process.platform === "darwin") {
        return ["/Applications/Arc.app/Contents/MacOS/Arc"];
      }
      if (process.platform !== "win32") return [];
      return [path.join(localAppData, "Microsoft", "WindowsApps", "Arc.exe")];
    },
    skin: {
      id: "arc",
      name: "Arc",
      tabStripBg: "#1b1c24",
      toolbarBg: "#252734",
      activeTabBg: "#252734",
      urlBarBg: "#191a22",
      borderColor: "rgba(255, 255, 255, 0.085)",
      accentColor: "#6c8cff",
    },
  },
  {
    id: "chromium",
    name: "Chromium",
    cdpPort: 9230,
    processName: "chrome",
    imageNames: ["chromium.exe", "chrome.exe"],
    candidates: () => {
      const { localAppData, programFiles } = getWinEnvPaths();
      if (process.platform === "linux") {
        return ["/usr/bin/chromium", "/usr/bin/chromium-browser"];
      }
      if (process.platform !== "win32") return [];
      return [
        path.join(localAppData, "Chromium", "Application", "chrome.exe"),
        path.join(programFiles, "Chromium", "Application", "chrome.exe"),
      ];
    },
    skin: {
      id: "chromium",
      name: "Chromium",
      tabStripBg: "#202124",
      toolbarBg: "#35363a",
      activeTabBg: "#35363a",
      urlBarBg: "#202124",
      borderColor: "rgba(255, 255, 255, 0.085)",
      accentColor: "#8ab4f8",
    },
  },
];

export function isSupportedBrowserId(value: unknown): value is BrowserId {
  return typeof value === "string" && (SUPPORTED_BROWSER_IDS as readonly string[]).includes(value);
}

export function getBrowserSpec(id: BrowserId): BrowserSpec {
  return BROWSER_SPECS.find((spec) => spec.id === id) ?? BROWSER_SPECS[0]!;
}

export function getBrowserSkin(id: BrowserId | "isolated" | null | undefined): BrowserSkin {
  if (!id || id === "isolated") return ISOLATED_BROWSER_SKIN;
  return getBrowserSpec(id).skin;
}

export function getBrowserCdpPort(id: BrowserId): number {
  return getBrowserSpec(id).cdpPort;
}
