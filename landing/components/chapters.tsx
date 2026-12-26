"use client";

import { useEffect, useState } from "react";
import { Icon } from "./icon";
import { FloatCard, ProductWindow } from "./product-window";

const chapters = [
  {
    id: "cockpit",
    label: "Cockpit",
    title: "Every mentee on one screen.",
    rest: "Progress, on-time rate, roadblocks and who needs attention, without opening five tabs.",
    points: ["Awaiting review, ranked by wait", "Needs attention before dropouts", "Assign work without leaving the clan"],
    screen: {
      src: "/product/mentor-cockpit.png",
      title: "Mentor cockpit",
      meta: "32 mentees",
      alt: "Pathment mentor cockpit showing awaiting review, needs attention, roadblocks and cohort on-time",
    },
    float: {
      eyebrow: "COHORT SIGNAL",
      title: "21 need attention",
      body: "The cockpit ranks support before someone disappears for a month.",
    },
  },
  {
    id: "roadmaps",
    label: "Roadmaps",
    title: "A sequence that advances on approval.",
    rest: "Build the steps once, assign the clan, and approving a step moves the mentee forward automatically.",
    points: ["Dependency-ordered steps", "Assign to a clan in one action", "HTML to MERN, TypeScript, Next.js"],
    screen: {
      src: "/product/mentor-roadmaps.png",
      title: "Curriculum · Roadmaps",
      meta: "21 steps",
      alt: "Pathment roadmap builder for Full Stack Engineering with tags and assign actions",
    },
    float: {
      eyebrow: "FULL STACK",
      title: "21 steps · assign",
      body: "View, edit and assign without rebuilding the journey for every cohort.",
    },
  },
  {
    id: "tasks",
    label: "Tasks",
    title: "Mentees always know the next step.",
    rest: "Ready work, mentor queue, overdue truth and submit live on the same learning record.",
    points: ["Ready / with mentor / completed", "Due dates that show overdue", "Submit work without leaving the task"],
    screen: {
      src: "/product/mentee-tasks.png",
      title: "My learning · Tasks",
      meta: "12 active",
      alt: "Pathment mentee task list with Apache Beam GSoC overdue and submit work",
    },
    float: {
      eyebrow: "IN PROGRESS",
      title: "8h · Apache Beam",
      body: "Custom · Medium · Due 8/22/2026. Submit work sits on the task itself.",
    },
  },
  {
    id: "progress",
    label: "Progress",
    title: "Outcomes measured fairly.",
    rest: "On-time rate, roadblocks and adjusted progress count the constraints a mentee actually logged.",
    points: ["On-time delivery, not vibes", "Daily log for showing up", "Adjusted progress for real life"],
    screen: {
      src: "/product/mentee-progress.png",
      title: "My progress",
      meta: "Overview",
      alt: "Pathment mentee progress with on-time rate, roadblocks and measured-fairly summary",
    },
    float: {
      eyebrow: "MEASURED FAIRLY",
      title: "100% on-time",
      body: "Progress and adjusted-for-constraints stay visible to the mentee and the mentor.",
    },
  },
] as const;

export function Chapters() {
  const [active, setActive] = useState<(typeof chapters)[number]["id"]>("cockpit");

  useEffect(() => {
    const nodes = chapters
      .map((chapter) => document.getElementById(chapter.id))
      .filter((node): node is HTMLElement => Boolean(node));
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible?.target.id) setActive(visible.target.id as (typeof chapters)[number]["id"]);
      },
      { rootMargin: "-22% 0px -52% 0px", threshold: [0.2, 0.55] },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);

  return (
    <section id="how" className="bg-[#fafafb]">
      <div className="frame">
        <div className="rails border-b border-[#eeeff1]">
          <div className="border-b border-[#eeeff1] px-5 pt-[112px] pb-10 sm:px-10 sm:pt-[132px] sm:pb-12">
            <h2 className="h2 max-w-[820px]">
              The same product mentors and mentees open every week.{" "}
              <span className="tone">Shot from a live Pathment workspace.</span>
            </h2>
          </div>

          <div className="sticky top-16 z-20 flex gap-1 overflow-x-auto border-b border-[#eeeff1] bg-[#fafafb]/95 px-3 py-2 backdrop-blur lg:hidden">
            {chapters.map((chapter) => (
              <a
                key={chapter.id}
                href={`#${chapter.id}`}
                className={`shrink-0 rounded-md px-2.5 py-1.5 text-[13px] ${
                  active === chapter.id ? "bg-white text-[#1a1c1e] shadow-[0_0_0_1px_#eeeff1]" : "text-[#8f99a8]"
                }`}
              >
                {chapter.label}
              </a>
            ))}
          </div>

          <div className="grid lg:grid-cols-[280px_1fr]">
            <nav className="sticky top-28 hidden self-start px-6 py-16 lg:block" aria-label="Product chapters">
              <p className="eye text-[#8f99a8]">Product</p>
              <ol className="mt-4">
                {chapters.map((chapter, index) => {
                  const on = active === chapter.id;
                  return (
                    <li key={chapter.id}>
                      <a
                        href={`#${chapter.id}`}
                        className={`flex items-center gap-3 border-l py-2.5 pl-3 text-[16px] tracking-[-0.01em] ${
                          on ? "border-[#00766c] text-[#1a1c1e]" : "border-transparent text-[#8f99a8]"
                        }`}
                      >
                        <span className="mono w-5 text-[12px]">{String(index + 1).padStart(2, "0")}</span>
                        {chapter.label}
                      </a>
                    </li>
                  );
                })}
              </ol>
            </nav>

            <div className="border-t border-[#eeeff1] lg:border-t-0 lg:border-l">
              {chapters.map((chapter, index) => (
                <article
                  id={chapter.id}
                  key={chapter.id}
                  className="scroll-mt-28 border-b border-[#eeeff1] px-5 py-14 last:border-b-0 sm:px-10 sm:py-[72px]"
                >
                  <p className="mono text-[13px] text-[#00766c]">
                    {String(index + 1).padStart(2, "0")} · {chapter.label}
                  </p>
                  <h3 className="h3 mt-3 max-w-[560px]">
                    {chapter.title} <span className="tone">{chapter.rest}</span>
                  </h3>

                  <div className="relative mt-8">
                    <ProductWindow
                      title={chapter.screen.title}
                      meta={chapter.screen.meta}
                      src={chapter.screen.src}
                      alt={chapter.screen.alt}
                    >
                      <FloatCard className="absolute top-16 -right-3 hidden w-[216px] xl:block">
                        <p className="mono text-[11px] tracking-[0.04em] text-[#00766c]">{chapter.float.eyebrow}</p>
                        <p className="mt-2 text-[15px] font-semibold tracking-[-0.02em] text-[#14171c]">{chapter.float.title}</p>
                        <p className="mt-2 text-[13px] leading-5 text-[#6f7988]">{chapter.float.body}</p>
                      </FloatCard>
                    </ProductWindow>
                  </div>

                  <ul className="mt-6 grid gap-px border border-[#eeeff1] bg-[#eeeff1] sm:grid-cols-3">
                    {chapter.points.map((point) => (
                      <li key={point} className="flex items-start gap-2 bg-[#fafafb] px-4 py-3 text-[14px] text-[#1a1c1e]">
                        <Icon name="check" size={14} className="mt-0.5 shrink-0 text-[#6f7988]" />
                        {point}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
