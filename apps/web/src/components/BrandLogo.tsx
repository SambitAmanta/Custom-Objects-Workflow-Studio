import React from "react";

interface BrandLogoProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = "md", className = "" }) => {
  const dims = size === "sm" ? "h-7 w-7" : size === "lg" ? "h-11 w-11" : "h-9 w-9";

  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 via-violet-600 to-sky-500 p-1.5 shadow-sm ring-1 ring-inset ring-white/20 ${dims} ${className}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none" className="h-full w-full text-white">
        <rect
          x="3.5"
          y="3.5"
          width="11"
          height="11"
          rx="3"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeOpacity="0.95"
        />
        <rect
          x="9.5"
          y="9.5"
          width="11"
          height="11"
          rx="3"
          stroke="currentColor"
          strokeWidth="2.1"
          fill="currentColor"
          fillOpacity="0.18"
        />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" />
      </svg>
    </div>
  );
};
