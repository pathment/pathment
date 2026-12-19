"use client";

import { useState } from "react";
import { Icon } from "./icon";

const links = [
  { href: "#how", label: "How it works" },
  { href: "#pricing", label: "Pricing" },
  { href: "https://www.pathment.me/docs", label: "Docs", external: true },
  { href: "https://www.pathment.me/demo", label: "Demo", external: true },
];

export function Header() {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState(true);

  return (
    <header className="sticky top-0 z-40">
      {notice && (
        <div className="relative bg-black text-white">
          <a href="#how" className="small flex h-10 items-center justify-center gap-1.5 px-10 text-white">
            Dev Weekends runs on Pathment — a standalone product for any mentorship program
            <Icon name="arrow" size={14} />
          </a>
          <button
            type="button"
            aria-label="Dismiss announcement"
            onClick={() => setNotice(false)}
            className="absolute top-1/2 right-3 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-white/80 hover:bg-white/10"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      <div className="border-b border-[#eeeff1] bg-white/95 backdrop-blur-md">
        <div className="frame">
          <div className="rails flex h-16 items-center justify-between gap-4 px-3 sm:px-5">
            <a href="#top" className="flex items-center gap-2.5">
              <img src="/logo-mark.svg" alt="" width={28} height={28} className="h-7 w-7" />
              <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#14171c]">Pathment</span>
            </a>
            <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
              {links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className="nav-link inline-flex items-center gap-1"
                  {...(link.external ? { target: "_blank", rel: "noreferrer" } : {})}
                >
                  {link.label}
                  {link.external && <Icon name="external" size={13} />}
                </a>
              ))}
            </nav>
            <div className="flex items-center gap-2">
              <a href="https://app.pathment.me/login" className="btn btn-secondary hidden sm:inline-flex">
                Sign in
              </a>
              <a href="https://app.pathment.me/register" className="btn btn-primary">
                Start for free
              </a>
              <button
                type="button"
                className="grid h-9 w-9 place-items-center rounded-[10px] border border-[#eeeff1] text-[#1a1c1e] lg:hidden"
                aria-expanded={open}
                aria-label={open ? "Close menu" : "Open menu"}
                onClick={() => setOpen((value) => !value)}
              >
                <Icon name={open ? "close" : "menu"} size={16} />
              </button>
            </div>
          </div>
          {open && (
            <div className="rails border-t border-[#eeeff1] px-3 py-3 lg:hidden">
              <nav className="flex flex-col" aria-label="Mobile">
                {links.map((link) => (
                  <a
                    key={link.href}
                    href={link.href}
                    className="nav-link"
                    onClick={() => setOpen(false)}
                    {...(link.external ? { target: "_blank", rel: "noreferrer" } : {})}
                  >
                    {link.label}
                  </a>
                ))}
                <a href="https://app.pathment.me/login" className="nav-link sm:hidden">
                  Sign in
                </a>
              </nav>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
