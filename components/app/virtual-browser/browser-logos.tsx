"use client";

import * as React from "react";
import { Globe } from "lucide-react";
import type { ClientBrowserId } from "./types";

interface BrowserLogoProps {
  browserId: ClientBrowserId | "isolated" | null | undefined;
  size?: number;
  className?: string;
}

export function BrowserBrandLogo({ browserId, size = 16, className }: BrowserLogoProps) {
  const uid = React.useId().replace(/:/g, "");

  switch (browserId) {
    case "brave": {
      const gradMain = `brave-o1-${uid}`;
      const gradTop = `brave-o2-${uid}`;
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 2770 2770"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <defs>
            <linearGradient id={gradMain} y1="51%" y2="51%">
              <stop offset="0.35" stopColor="#ff5500" />
              <stop offset="0.65" stopColor="#ff2000" />
            </linearGradient>
            <linearGradient id={gradTop} x1="2%" y1="51%" y2="51%">
              <stop offset="0" stopColor="#ff452a" />
              <stop offset="1" stopColor="#ff2000" />
            </linearGradient>
          </defs>
          <path
            fill={`url(#${gradMain})`}
            d="M2395 723l60-147-170-176c-92-92-288-38-288-38l-222-252H992L769 363s-196-53-288 37L311 575l60 147-75 218 250 953c52 204 87 283 234 387l457 310c44 27 98 74 147 74s103-47 147-74l457-310c147-104 182-183 234-387l250-953z"
          />
          <path
            fill="#ffffff"
            d="M1935 524s287 347 287 420c0 75-36 94-72 133l-215 230c-20 20-63 54-38 113 25 60 60 134 20 210-40 77-110 128-155 120a820 820 0 01-190-90c-38-25-160-126-160-165s126-110 150-124c23-16 130-78 132-102s2-30-30-90-88-140-80-192c10-52 100-80 167-105l207-78c16-8 12-15-36-20-48-4-183-22-244-5s-163 43-173 57c-8 14-16 14-7 62l58 315c4 40 12 67-30 77-44 10-117 27-142 27s-99-17-142-27-35-37-30-77c4-40 48-268 57-315 10-48 1-48-7-62-10-14-113-40-174-57-60-17-196 1-244 6-48 4-52 10-36 20l207 77c66 25 158 53 167 105 10 53-47 132-80 192s-32 66-30 90 110 86 132 102c24 15 150 85 150 124s-119 140-159 165a820 820 0 01-190 90c-45 8-115-43-156-120-40-76-4-150 20-210 25-60-17-92-38-113l-215-230c-35-37-71-57-71-131s287-420 287-420l273 44c32 0 103-27 168-50 65-20 110-22 110-22s44 0 110 22 136 50 168 50c33 0 275-47 275-47zm-215 1328c18 10 7 32-10 44l-254 198c-20 20-52 50-73 50s-52-30-73-50a13200 13200 0 00-255-198c-16-12-27-33-10-44l150-80a870 870 0 01188-73c15 0 110 34 187 73l150 80z"
          />
          <path
            fill={`url(#${gradTop})`}
            d="M1999 363l-224-253H992L769 363s-196-53-288 37c0 0 260-23 350 123l276 47c32 0 103-27 168-50 65-20 110-22 110-22s44 0 110 22 136 50 168 50c33 0 275-47 275-47 90-146 350-123 350-123-92-92-288-38-288-38"
          />
        </svg>
      );
    }

    case "chrome":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <circle cx="12" cy="12" r="9.5" fill="#4285F4" />
          <path d="M12 2.5A9.5 9.5 0 0 1 20.3 7.4H12A4.6 4.6 0 0 0 8.02 9.7L3.85 2.5A9.5 9.5 0 0 1 12 2.5Z" fill="#EA4335" />
          <path d="M3.85 7.2A9.5 9.5 0 0 0 11.5 21.5L15.6 14.4A4.6 4.6 0 0 1 7.6 13.3L3.85 7.2Z" fill="#34A853" />
          <path d="M20.3 7.4A9.5 9.5 0 0 1 11.5 21.5L15.6 14.4A4.6 4.6 0 0 0 12 7.4H20.3Z" fill="#FBBC05" />
          <circle cx="12" cy="12" r="4.6" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="3.6" fill="#4285F4" />
        </svg>
      );

    case "edge":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <circle cx="12" cy="12" r="9.5" fill="#0078D4" />
          <path d="M20.7 13.8C19.8 18.2 15.8 21.5 11.1 21.5C6.8 21.5 3.2 18.4 2.6 14.2C4.2 17.1 7.5 18.5 11.1 18.1C14.7 17.7 17.8 16.1 20.7 13.8Z" fill="#1490DF" />
          <path d="M4.2 8.2C6.1 4.6 10.3 2.7 14.5 3.6C18.6 4.5 21.2 8.2 20.8 12.1C19.3 10.4 16.8 9.7 14.4 10.4C11.9 11.1 10.2 13.1 10.1 15.5C6.7 15.3 3.9 12.4 4.2 8.2Z" fill="#35C1F1" />
          <circle cx="13.5" cy="13.5" r="3.2" fill="#0C59A4" />
        </svg>
      );

    case "opera":
    case "opera-gx":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <circle cx="12" cy="12" r="9.5" fill={browserId === "opera-gx" ? "#FA1E4E" : "#FF1B2D"} />
          <ellipse cx="12" cy="12" rx="4.2" ry="6.6" fill="#141517" />
        </svg>
      );

    case "vivaldi":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#EF3939" />
          <path d="M7.6 8.2L11.2 15.6C11.6 16.3 12.6 16.3 13 15.6L16.4 8.7C16.7 8.1 16.2 7.4 15.5 7.5C14.7 7.6 14.2 8.3 14.3 9.1C14.4 10.2 13.7 11.1 12.6 11.2C11.7 11.3 10.9 10.8 10.6 9.9L9.4 7.7C9 7.1 7.3 7.5 7.6 8.2Z" fill="#FFFFFF" />
        </svg>
      );

    case "arc":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#4F6BF6" />
          <path d="M7.5 16.8L12 6.8L16.5 16.8M9.5 13.4H14.5" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "chromium":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <circle cx="12" cy="12" r="9.5" fill="#3B82F6" />
          <path d="M12 2.5A9.5 9.5 0 0 1 20.3 7.4H12A4.6 4.6 0 0 0 8.02 9.7L3.85 2.5A9.5 9.5 0 0 1 12 2.5Z" fill="#60A5FA" />
          <path d="M20.3 7.4A9.5 9.5 0 0 1 11.5 21.5L15.6 14.4A4.6 4.6 0 0 0 12 7.4H20.3Z" fill="#93C5FD" />
          <circle cx="12" cy="12" r="4.6" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="3.4" fill="#2563EB" />
        </svg>
      );

    default:
      return (
        <Globe width={size} height={size} className={className || "text-muted-foreground"} strokeWidth={1.6} aria-hidden="true" />
      );
  }
}
