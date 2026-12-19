import { Icon } from "./icon";
import { Band } from "./frame";
import { ProductWindow } from "./product-window";
import { ProofChart } from "./proof-chart";

const proof = [
  ["1,091", "Members in one workspace"],
  ["5,244", "Submissions reviewed"],
  ["22h", "Median time to review"],
  ["519", "Certificates issued"],
];

const today = [
  "A spreadsheet for the roster",
  "An intake form for applications",
  "A group chat for support",
  "A shared folder for submissions",
  "Someone’s memory for who approved what",
];

const withPathment = [
  "Members, cohorts and mentor-led clans",
  "Applications, assessments and placement",
  "Messages, check-ins and community feeds",
  "Submissions, reviews and roadblocks",
  "Every decision, with who made it and when",
];

const roles = [
  {
    title: "Program admins",
    points: ["Run admissions and cohorts", "Manage mentors and mentees", "Track progress and roadblocks", "Read program reports"],
  },
  {
    title: "Mentors",
    points: ["Open a queue ordered by wait time", "Approve or request changes on the work", "Run the weekly clan review", "See roadblocks before dropouts"],
  },
  {
    title: "Mentees",
    points: ["See the next task, not the whole pile", "Get feedback on the submission", "Check in with a named clan", "Earn a certificate from approved work"],
  },
];

const record = [
  { icon: "users" as const, title: "Members", body: "Cohorts and mentor-led clans, with a person responsible for each group." },
  { icon: "learn" as const, title: "Applications", body: "Assessments by level, proctored answers, and a review you can overrule." },
  { icon: "message" as const, title: "Messages", body: "Check-ins and community feeds stay next to the work they are about." },
  { icon: "task" as const, title: "Submissions", body: "The file, the review, and the roadblock live on the same record." },
  { icon: "certificate" as const, title: "Decisions", body: "Who approved what, and when, without reconstructing it from chat." },
];

const plans = [
  {
    name: "Community",
    price: "Free",
    cadence: "forever",
    note: "For communities and first pilots. Mentors and admins are always free.",
    points: ["Up to 100 participants", "2 programs, 5 clans", "Certificates and AI evaluation"],
    cta: "Start for free",
    href: "https://app.pathment.me/register",
    popular: false,
  },
  {
    name: "Program",
    price: "$249",
    cadence: "per month, billed yearly",
    note: "Or $299 month to month. For one bootcamp, fellowship or trainee program.",
    points: ["Up to 300 participants", "5 programs, 25 clans", "Advanced analytics"],
    cta: "Get Program",
    href: "https://www.pathment.me/contact?plan=Program",
    popular: true,
  },
  {
    name: "Academy",
    price: "$699",
    cadence: "per month, billed yearly",
    note: "Or $849 month to month. For providers running several cohorts at once.",
    points: ["Up to 1,500 participants", "Unlimited programs and clans", "Advanced analytics"],
    cta: "Get Academy",
    href: "https://www.pathment.me/contact?plan=Academy",
    popular: false,
  },
  {
    name: "Institution",
    price: "$12k",
    cadence: "per year and up",
    note: "Annual contract for academies, employers and funders.",
    points: ["Unlimited participants", "Unlimited programs and clans", "Advanced analytics"],
    cta: "Talk to us",
    href: "https://www.pathment.me/contact?plan=Institution",
    popular: false,
  },
];

const faqs = [
  ["Is the Community plan really free?", "Yes. Community is free for up to 100 participants, so you can run a cohort end to end before you commit. Mentors and admins never count toward a limit, and no card is needed."],
  ["What does Pathment replace?", "Usually a spreadsheet for the roster, a form for intake, a chat group for support, a folder for submissions, and somebody’s memory for who approved what. Pathment puts all five on one record."],
  ["Will volunteer mentors actually use it?", "Mentors open a review queue ordered by who has waited longest, and they can approve or request changes on the work, on the web or from the Android app. There is nothing extra to install on their side."],
  ["How do people join a workspace?", "Applicants come in through a shareable apply link and your assessment. Accepted members are invited, or join through a clan link, so nobody creates an organization by accident."],
  ["What is a clan?", "A mentor-led group inside a program. Mentees get a smaller circle for check-ins, and you can review the program clan by clan instead of staring at two hundred individuals."],
  ["Which AI does Pathment use?", "Yours. Pathment is bring-your-own-key and works with any OpenAI-compatible provider, including OpenAI, Anthropic, Groq and OpenRouter. AI can draft roadmaps and evaluations. It never makes the approval."],
  ["Who owns the data?", "You do. Pathment does not sell personal information. Connections are encrypted, and a member can ask for a copy of their data or have their account deleted."],
];

export function Proof() {
  return (
    <Band id="proof" className="relative">
      <div className="px-5 pt-28 pb-20 sm:px-10 sm:pt-[132px]">
        <div className="flex items-center gap-3">
          <img src="/dev-weekends.png" alt="" width={36} height={36} className="h-9 w-9 rounded-full" />
          <p className="mono text-[13px] text-[#00766c]">Dev Weekends · 7 June to 13 October 2026</p>
        </div>
        <h2 className="h2 mt-5 max-w-[720px]">
          A real fellowship, on one workspace.{" "}
          <span className="tone">Members, reviews and certificates from the same record.</span>
        </h2>
        <p className="mt-4 max-w-[54ch] text-[15px] leading-6 font-medium text-[#5f6978]">
          Dev Weekends runs on Pathment. Pathment is a standalone product — built for any fellowship,
          bootcamp, or mentor-led cohort, not just this one.
        </p>
        <dl className="mt-12 grid max-w-[920px] grid-cols-2 gap-x-8 gap-y-8 md:grid-cols-4">
          {proof.map(([value, label]) => (
            <div key={label} className="border-l border-[#00766c] pl-3">
              <dt className="stat">{value}</dt>
              <dd className="mt-2 text-[14px] leading-snug font-medium text-[#5f6978]">{label}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-10 rounded-[12px] border border-[#eeeff1] bg-[#fafafb] px-3 pt-3 pb-2 sm:px-5 sm:pt-4">
          <div className="flex flex-wrap items-end justify-between gap-3 px-1">
            <div>
              <p className="eye text-[#8b95a5]">Growth</p>
              <p className="mt-1 text-[15px] font-semibold tracking-[-0.02em] text-[#14171c]">
                Members and reviews over the cohort
              </p>
            </div>
            <p className="text-[13px] font-medium text-[#5f6978]">
              47 clans · 306 applications · 22h median review
            </p>
          </div>
          <ProofChart />
        </div>
      </div>
    </Band>
  );
}

export function Problem() {
  return (
    <section className="bg-[#fafafb]">
      <div className="frame">
        <div className="rails border-b border-[#eeeff1] px-5 pt-[132px] pb-16 sm:px-10 sm:pb-20">
          <h2 className="h2 max-w-[896px]">
            Five tools and a memory, replaced by one record. <span className="tone">Mentorship rarely fails in the session. It fails between them.</span>
          </h2>
          <div className="mt-14 grid border border-[#eeeff1] bg-white md:grid-cols-2">
            <div className="border-b border-[#eeeff1] p-6 sm:p-8 md:border-r md:border-b-0">
              <p className="eye text-[#8f99a8]">Today</p>
              <ul className="mt-5 space-y-3">
                {today.map((item) => (
                  <li key={item} className="text-[15px] text-[#1a1c1e]">{item}</li>
                ))}
              </ul>
              <p className="mt-6 max-w-[36ch] text-[14px] leading-6 text-[#6f7988]">
                The program lead finds out someone was stuck for a month at the retro, when it is already too late to help.
              </p>
            </div>
            <div className="p-6 sm:p-8">
              <p className="eye text-[#00766c]">With Pathment</p>
              <ul className="mt-5 space-y-3">
                {withPathment.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-[15px] text-[#1a1c1e]">
                    <Icon name="check" size={15} className="mt-0.5 shrink-0 text-[#6f7988]" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-6 max-w-[40ch] text-[14px] leading-6 text-[#6f7988]">
                The roadmap, the submission, the review and the roadblock stay visible to the person who needs them.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Roles() {
  const chips = ["Access by role", "Two-factor sign-in", "Encrypted in transit", "Data never sold", "Export or delete", "Your own AI key"];
  return (
    <Band>
      <div className="px-5 py-24 sm:px-10 sm:py-[132px]">
        <h2 className="h2 mx-auto max-w-[760px] text-center">
          One workspace, three jobs. <span className="tone">Admins, mentors and mentees stay on the same record.</span>
        </h2>
        <div className="mx-auto mt-12 max-w-[980px]">
          <ProductWindow
            title="This week · Mentee"
            meta="Keep moving forward"
            src="/product/mentee-week.png"
            alt="Pathment mentee dashboard with ready work, mentor queue, completed work and next-up task"
          />
        </div>
        <div className="mt-10 grid border border-[#eeeff1] md:grid-cols-3">
          {roles.map((role) => (
            <div key={role.title} className="border-b border-[#eeeff1] p-6 last:border-b-0 md:border-r md:border-b-0 md:p-7 md:last:border-r-0">
              <h3 className="text-[16px] font-semibold tracking-[-0.02em] text-[#14171c]">{role.title}</h3>
              <ul className="mt-4 space-y-2.5">
                {role.points.map((point) => (
                  <li key={point} className="text-[14px] leading-6 text-[#6f7988]">{point}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <ul className="mt-8 flex flex-wrap justify-center gap-2">
          {chips.map((chip) => (
            <li key={chip} className="inline-flex h-7 items-center rounded-[8px] border border-[#eeeff1] bg-white px-3 text-[13px] text-[#1a1c1e] shadow-[0_1px_2px_rgba(16,16,16,0.04)]">
              {chip}
            </li>
          ))}
        </ul>
        <p className="mx-auto mt-6 max-w-[520px] text-center text-[14px] text-[#6f7988]">
          Mentors review between meetings. Mentees see the next step. Admins clear intake from the Android app.{" "}
          <a className="text-[#1a1c1e] underline decoration-[#d8dbe1] underline-offset-4" href="https://play.google.com/store/apps/details?id=me.pathment.app">
            Get it on Google Play
          </a>
        </p>
      </div>
    </Band>
  );
}

export function RecordChapter() {
  return (
    <Band dark>
      <div className="relative overflow-hidden px-5 pt-20 pb-10 text-center sm:px-10 sm:pt-24 sm:pb-12">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            backgroundImage:
              "repeating-linear-gradient(90deg, transparent, transparent 3px, rgba(255,255,255,0.035) 3px, rgba(255,255,255,0.035) 4px)",
          }}
        />
        <p className="relative text-[14px] text-[#8f99a8]">The only place the program lives</p>
        <h2 className="display relative mt-3">One record.</h2>
        <svg viewBox="0 0 1200 72" className="relative mx-auto mt-6 w-full max-w-[720px]" aria-hidden>
          <defs>
            <linearGradient id="rim" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#e7a15a" />
              <stop offset="0.38" stopColor="#f0d48a" />
              <stop offset="0.68" stopColor="#3dbea8" />
              <stop offset="1" stopColor="#00766c" />
            </linearGradient>
          </defs>
          <path d="M40 8 A 560 560 0 0 0 1160 8" fill="none" stroke="url(#rim)" strokeWidth="2" opacity="0.9" />
        </svg>
      </div>
      <div className="grid grid-cols-1 gap-px bg-white/10 sm:grid-cols-2 lg:grid-cols-5">
        {record.map((item, index) => (
          <div key={item.title} className={`flex min-h-[210px] flex-col justify-between bg-[#101010] px-5 py-6 ${index === 4 ? "sm:col-span-2 lg:col-span-1" : ""}`}>
            <Icon name={item.icon} size={18} className="text-white" />
            <div>
              <h3 className="text-[14px] text-white">{item.title}</h3>
              <p className="mt-2 text-[14px] leading-[1.45] text-[#a3acb8]">{item.body}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="grid border-t border-white/10 lg:grid-cols-2">
        <div className="border-b border-white/10 px-5 py-16 sm:px-10 lg:border-r lg:border-b-0 lg:py-20">
          <p className="inline-flex h-6 items-center rounded-full border border-white/15 px-2.5 text-[12px] text-[#d7f3ee]">Your key</p>
          <h3 className="mt-5 max-w-[478px] text-[40px] leading-[1.1] font-medium tracking-[-0.01em] text-white max-sm:text-[32px]">
            Bring your own model. <span className="text-[#8f99a8]">The mentor still decides.</span>
          </h3>
          <p className="mt-4 max-w-[42ch] text-[16px] leading-[1.45] text-[#a3acb8]">
            Pathment works with any OpenAI-compatible provider. AI can draft a roadmap or an evaluation. Approval stays with a person.
          </p>
          <a href="https://www.pathment.me/docs" className="btn btn-dark-fill mt-7">
            Read the docs
            <Icon name="arrow" size={14} />
          </a>
        </div>
        <div className="flex min-h-[280px] items-center px-6 py-12 sm:px-10">
          <Flow />
        </div>
      </div>
    </Band>
  );
}

function Flow() {
  const steps = [
    { label: "Apply", icon: "apply" as const },
    { label: "Place", icon: "place" as const },
    { label: "Review", icon: "review" as const },
    { label: "Certify", icon: "certify" as const },
  ];
  return (
    <ol className="relative flex w-full items-start justify-between" aria-label="Apply, place, review, then certify">
      <span
        aria-hidden
        className="absolute top-5 right-[12%] left-[12%] border-t border-dashed border-white/30"
      />
      {steps.map((step) => (
        <li key={step.label} className="relative z-[1] flex w-[72px] flex-col items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-[10px] border border-white/20 bg-[#101010] text-white">
            <Icon name={step.icon} size={18} />
          </span>
          <span className="text-[14px] font-medium tracking-[-0.015em] text-white">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

export function Pricing() {
  return (
    <Band id="pricing">
      <div className="px-5 py-24 sm:px-10 sm:py-[132px]">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <h2 className="h2 max-w-[640px]">
            Simple, transparent pricing. <span className="tone">Priced by participants, the mentees in the program.</span>
          </h2>
          <p className="max-w-[320px] text-[14px] leading-6 text-[#6f7988]">
            Mentors and admins are always free. No card, and no automatic charge. A person confirms the plan fits before anything changes.
          </p>
        </div>
        <div className="mt-12 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {plans.map((plan) => (
            <article key={plan.name} className="flex flex-col rounded-[12px] border border-[#eeeff1] bg-white p-5">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[16px] text-[#1a1c1e]">{plan.name}</h3>
                {plan.popular && <span className="mono text-[11px] text-[#00766c]">MOST POPULAR</span>}
              </div>
              <p className="stat mt-6 text-[40px] text-[#14171c]">{plan.price}</p>
              <p className="mt-2 text-[13px] text-[#6f7988]">{plan.cadence}</p>
              <p className="mt-4 min-h-[66px] text-[14px] leading-6 text-[#6f7988]">{plan.note}</p>
              <ul className="mt-4 space-y-2 border-t border-[#eeeff1] pt-4">
                {plan.points.map((point) => (
                  <li key={point} className="flex items-start gap-2 text-[14px] text-[#1a1c1e]">
                    <Icon name="check" size={14} className="mt-0.5 shrink-0 text-[#6f7988]" />
                    {point}
                  </li>
                ))}
              </ul>
              <a href={plan.href} className="btn btn-primary mt-6 w-full">
                {plan.cta}
              </a>
            </article>
          ))}
        </div>
        <p className="mt-6 max-w-[680px] text-[14px] leading-6 text-[#6f7988]">
          Nonprofits and student communities get 50% off any paid plan, and programs in South Asia are billed in local currency.{" "}
          <a className="text-[#1a1c1e] underline decoration-[#d8dbe1] underline-offset-4" href="https://www.pathment.me/pricing">
            Compare plans in detail
          </a>
        </p>
      </div>
    </Band>
  );
}

export function Faq() {
  return (
    <section className="bg-[#fafafb]">
      <div className="frame">
        <div className="rails grid gap-10 border-b border-[#eeeff1] px-5 py-24 sm:px-10 sm:py-[132px] lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
          <h2 className="h2 max-w-[16ch]">
            Before you ask. <span className="tone">A person answers, usually the same day.</span>
          </h2>
          <div className="border-t border-[#eeeff1]">
            {faqs.map(([question, answer]) => (
              <details key={question} className="group border-b border-[#eeeff1]">
                <summary className="flex cursor-pointer items-center justify-between gap-4 py-4 text-[16px] text-[#1a1c1e]">
                  {question}
                  <span className="chev grid h-7 w-7 shrink-0 place-items-center rounded-full border border-[#eeeff1] bg-white text-[#1a1c1e]">
                    <Icon name="chevron" size={14} />
                  </span>
                </summary>
                <p className="max-w-[62ch] pb-5 text-[14px] leading-6 text-[#6f7988]">{answer}</p>
              </details>
            ))}
            <a href="https://www.pathment.me/contact" className="mt-5 inline-flex items-center gap-1.5 text-[14px] text-[#1a1c1e]">
              Send a question
              <Icon name="arrow" size={14} />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Close() {
  return (
    <Band dark>
      <div className="px-5 py-16 text-center sm:py-20">
        <h2 className="cta-title mx-auto max-w-[16ch]">Your next cohort deserves a better way to run.</h2>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <a href="https://www.pathment.me/contact" className="btn btn-dark-line">
            Talk to us
          </a>
          <a href="https://app.pathment.me/register" className="btn btn-dark-fill">
            Start for free
          </a>
        </div>
      </div>
    </Band>
  );
}

const footer = [
  {
    title: "Product",
    links: [
      ["How it works", "#how"],
      ["Pricing", "#pricing"],
      ["Demo", "https://www.pathment.me/demo"],
      ["Docs", "https://www.pathment.me/docs"],
    ],
  },
  {
    title: "Workspace",
    links: [
      ["Sign in", "https://app.pathment.me/login"],
      ["Start for free", "https://app.pathment.me/register"],
      ["Android app", "https://play.google.com/store/apps/details?id=me.pathment.app"],
    ],
  },
  {
    title: "Company",
    links: [
      ["Contact", "https://www.pathment.me/contact"],
      ["Privacy", "https://www.pathment.me/privacy"],
    ],
  },
];

export function Footer() {
  return (
    <footer className="bg-[#101010] text-white">
      <div className="frame">
        <div className="rails-dark px-5 pt-10 pb-6 sm:px-10">
          <div className="flex flex-col gap-8 sm:flex-row sm:items-start sm:justify-between sm:gap-12">
            <a href="#top" className="flex shrink-0 items-center gap-2.5">
              <img src="/logo-mark.svg" alt="" width={28} height={28} className="h-7 w-7" />
              <span className="text-[15px] font-semibold tracking-[-0.02em]">Pathment</span>
            </a>
            <div className="grid grid-cols-2 gap-x-10 gap-y-6 sm:grid-cols-3 sm:gap-x-14">
              {footer.map((column) => (
                <div key={column.title}>
                  <p className="text-[13px] font-medium text-[#8f99a8]">{column.title}</p>
                  <ul className="mt-2.5 space-y-1.5">
                    {column.links.map(([label, href]) => (
                      <li key={label}>
                        <a href={href} className="text-[14px] text-white/90 hover:text-white">
                          {label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-8 flex flex-col gap-2 border-t border-white/10 pt-4 text-[12px] text-[#8f99a8] sm:flex-row sm:justify-between">
            <p>© {new Date().getFullYear()} Pathment</p>
            <p>Mentorship programs, on one record.</p>
          </div>
        </div>
      </div>
    </footer>
  );
}
