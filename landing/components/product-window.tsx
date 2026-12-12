import type { ReactNode } from "react";

export function ProductWindow({
  title,
  meta,
  src,
  alt,
  className = "",
  children,
  fade = true,
  aspect = "1024 / 600",
}: {
  title: string;
  meta?: string;
  src: string;
  alt: string;
  className?: string;
  children?: ReactNode;
  fade?: boolean;
  aspect?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <div className="overflow-hidden rounded-[12px] border border-[#eeeff1] bg-white shadow-[0_28px_70px_-28px_rgba(16,16,16,0.42)]">
        <div className="flex h-11 items-center gap-3 border-b border-[#eeeff1] bg-white px-4">
          <span className="flex gap-1.5" aria-hidden>
            <i className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
            <i className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
            <i className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
          </span>
          <span className="text-[13px] font-medium tracking-[-0.01em] text-[#1a1c1e]">{title}</span>
          {meta ? <span className="ml-auto hidden text-[12px] text-[#8f99a8] sm:inline">{meta}</span> : null}
        </div>
        <div className="relative overflow-hidden bg-[#f4f7f6]" style={{ aspectRatio: aspect }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={alt}
            width={1024}
            height={600}
            className="h-full w-full object-cover object-top"
            decoding="async"
          />
          {fade ? (
            <>
              <div className="pointer-events-none absolute inset-y-0 right-0 w-[12%] bg-gradient-to-l from-white via-white/55 to-transparent" />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[14%] bg-gradient-to-t from-white via-white/40 to-transparent" />
            </>
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );
}

export function FloatCard({
  children,
  className = "",
  dark = false,
}: {
  children: ReactNode;
  className?: string;
  dark?: boolean;
}) {
  return (
    <aside
      className={`rounded-[12px] p-4 shadow-[0_18px_48px_-22px_rgba(16,16,16,0.45)] ${
        dark ? "border border-white/12 bg-[#101010] text-white" : "border border-[#eeeff1] bg-white"
      } ${className}`}
    >
      {children}
    </aside>
  );
}
