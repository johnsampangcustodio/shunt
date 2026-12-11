import React from "react";

interface KeywayMarkProps {
  size?: number;
  variant?: "primary" | "reverse";
  className?: string;
}

/**
 * Shunt "Keyway" symbol: a circle with a machined diagonal keyway cutout.
 * - primary: Celery (#DDE9A2) disc with Aubergine (#342431) cutout
 * - reverse: Aubergine (#342431) disc with Celery (#DDE9A2) cutout
 */
export function KeywayMark({
  size = 32,
  variant = "reverse",
  className = "",
}: KeywayMarkProps) {
  const discColor = variant === "primary" ? "#DDE9A2" : "#342431";
  const cutoutColor = variant === "primary" ? "#342431" : "#DDE9A2";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle cx="20" cy="20" r="19" fill={discColor} />
      <path
        d="M14.4 11.2C11.1 11.2 8.8 14.0 9.3 17.2C9.8 19.9 12.1 21.5 14.5 21.9C17.1 22.3 19.9 23.6 22.9 26.5C24.5 28.1 26.6 28.9 28.5 28.1C30.4 27.3 31.1 25.1 30.3 23.1C28.8 19.5 25.5 15.9 21.6 13.6C19.4 12.3 17.0 11.2 14.4 11.2Z"
        fill={cutoutColor}
      />
    </svg>
  );
}

export function KeywayLockup({
  variant = "on-light",
}: {
  variant?: "on-dark" | "on-light";
}) {
  const isDark = variant === "on-dark";
  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <KeywayMark size={30} variant={isDark ? "primary" : "reverse"} />
      <span
        className={`text-[22px] font-bold tracking-[-0.04em] leading-none lowercase ${
          isDark ? "text-[#DDE9A2]" : "text-[#342431]"
        }`}
      >
        shunt
      </span>
    </div>
  );
}
