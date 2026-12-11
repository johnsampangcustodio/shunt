interface KeywayMarkProps {
  size?: number;
  className?: string;
}

export function KeywayMark({ size = 32, className = "" }: KeywayMarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" className={className} aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M60 0C93.137 0 120 26.863 120 60C120 93.137 93.137 120 60 120C26.863 120 0 93.137 0 60C0 26.863 26.863 0 60 0Z M46 35C36 35 29 42 29 52C29 62 36 70 46 70C50 70 54 68 57 66C59 64 62 64 64 66L76 78C80 82 86 82 90 78C94 74 94 68 90 64L71 45C64 38 55 35 46 35Z" />
    </svg>
  );
}

export function KeywayLockup() {
  return (
    <span className="inline-flex items-center gap-2 select-none">
      <KeywayMark size={27} />
      <span className="font-display text-[27px] font-bold leading-none tracking-[-0.07em]">shunt</span>
    </span>
  );
}
