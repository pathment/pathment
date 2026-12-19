import type { ReactNode } from "react";

export function Band({
  id,
  children,
  dark = false,
  className = "",
}: {
  id?: string;
  children: ReactNode;
  dark?: boolean;
  className?: string;
}) {
  return (
    <section id={id} className={`${dark ? "bg-[#101010] text-white" : "bg-white"} ${className}`}>
      <div className="frame">
        <div className={`${dark ? "rails-dark" : "rails"} border-b ${dark ? "border-white/10" : "border-[#eeeff1]"}`}>
          {children}
        </div>
      </div>
    </section>
  );
}
