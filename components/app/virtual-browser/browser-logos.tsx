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
  switch (browserId) {
    case "brave":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <path
            d="M12 2.2L4.2 5.4L5.8 14.5L12 21.8L18.2 14.5L19.8 5.4L12 2.2Z"
            fill="#FB542B"
          />
          <path
            d="M12 2.2L19.8 5.4L18.2 14.5L12 21.8V2.2Z"
            fill="#E03E1A"
          />
          <path
            d="M8.4 8.5L12 7.2L15.6 8.5L14.5 11.4L12 10.6L9.5 11.4L8.4 8.5ZM10.1 13.7L12 15.1L13.9 13.7L12 17.5L10.1 13.7Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "chrome":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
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
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <circle cx="12" cy="12" r="9.5" fill="#0078D4" />
          <path
            d="M20.7 13.8C19.8 18.2 15.8 21.5 11.1 21.5C6.8 21.5 3.2 18.4 2.6 14.2C4.2 17.1 7.5 18.5 11.1 18.1C14.7 17.7 17.8 16.1 20.7 13.8Z"
            fill="#1490DF"
          />
          <path
            d="M4.2 8.2C6.1 4.6 10.3 2.7 14.5 3.6C18.6 4.5 21.2 8.2 20.8 12.1C19.3 10.4 16.8 9.7 14.4 10.4C11.9 11.1 10.2 13.1 10.1 15.5C6.7 15.3 3.9 12.4 4.2 8.2Z"
            fill="#35C1F1"
          />
          <circle cx="13.5" cy="13.5" r="3.2" fill="#0C59A4" />
        </svg>
      );

    case "opera":
    case "opera-gx":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <circle cx="12" cy="12" r="9.5" fill={browserId === "opera-gx" ? "#FA1E4E" : "#FF1B2D"} />
          <ellipse cx="12" cy="12" rx="4.2" ry="6.6" fill="#141517" />
        </svg>
      );

    case "vivaldi":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#EF3939" />
          <path
            d="M7.6 8.2L11.2 15.6C11.6 16.3 12.6 16.3 13 15.6L16.4 8.7C16.7 8.1 16.2 7.4 15.5 7.5C14.7 7.6 14.2 8.3 14.3 9.1C14.4 10.2 13.7 11.1 12.6 11.2C11.7 11.3 10.9 10.8 10.6 9.9L9.4 7.7C9 7.1 7.3 7.5 7.6 8.2Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "arc":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#4F6BF6" />
          <path
            d="M7.5 16.8L12 6.8L16.5 16.8M9.5 13.4H14.5"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "chromium":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <circle cx="12" cy="12" r="9.5" fill="#3B82F6" />
          <path d="M12 2.5A9.5 9.5 0 0 1 20.3 7.4H12A4.6 4.6 0 0 0 8.02 9.7L3.85 2.5A9.5 9.5 0 0 1 12 2.5Z" fill="#60A5FA" />
          <path d="M20.3 7.4A9.5 9.5 0 0 1 11.5 21.5L15.6 14.4A4.6 4.6 0 0 0 12 7.4H20.3Z" fill="#93C5FD" />
          <circle cx="12" cy="12" r="4.6" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="3.4" fill="#2563EB" />
        </svg>
      );

    default:
      return (
        <Globe
          width={size}
          height={size}
          className={className || "text-muted-foreground"}
          strokeWidth={1.6}
          aria-hidden="true"
        />
      );
  }
}
