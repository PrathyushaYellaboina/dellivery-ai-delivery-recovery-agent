import React from "react";

interface BrandLogoProps {
  compact?: boolean;
  dark?: boolean;
}

/** Simple geometric delivery route mark for Dellivery AI. */
export function BrandLogo({ compact = false, dark = false }: BrandLogoProps) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="32" height="32" rx="8" fill="#2563EB" />
        <path
          d="M8.5 21.5L13.5 16.5L17.5 20.5L23.5 11.5"
          stroke="white"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="8.5" cy="21.5" r="2" fill="white" />
        <path
          d="M19.5 11.5H23.5V15.5"
          stroke="white"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (
        <div className="min-w-0 leading-tight">
          <div
            className={`text-[15px] font-bold tracking-tight font-display whitespace-nowrap ${
              dark ? "text-white" : "text-[#0F172A]"
            }`}
          >
            Dellivery AI
          </div>
          <div
            className={`text-[11px] truncate ${
              dark ? "text-[#94A3B8]" : "text-[#64748B]"
            }`}
          >
            Delivery Recovery Platform
          </div>
        </div>
      )}
    </div>
  );
}
