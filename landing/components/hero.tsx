import { Icon } from "./icon";
import { FloatCard, ProductWindow } from "./product-window";

export function Hero() {
  return (
    <section className="relative overflow-hidden bg-white">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-[-40px] h-[560px]"
        style={{
          background:
            "radial-gradient(64% 72% at 50% 100%, rgba(0,118,108,0.18), rgba(0,118,108,0.05) 44%, transparent 72%)",
        }}
      />
      <div className="frame relative">
        <div className="rails border-b border-[#eeeff1]">
          <div className="hero-in mx-auto flex max-w-[1069px] flex-col items-center px-5 pt-[68px] text-center sm:pt-[84px]">
            <a
              href="#how"
              className="inline-flex h-[30px] items-center gap-1.5 rounded-[13px] border border-[#eeeff1] bg-white/90 px-3 text-[13px] font-semibold tracking-[-0.014em] text-[#14171c]"
            >
              Proof from Dev Weekends · Pathment is standalone
              <Icon name="arrow" size={13} />
            </a>
            <h1 className="h1 mt-5 max-w-[14ch]">
              Mentorship programs that deliver.
            </h1>
            <p className="lede mt-5 max-w-[36ch]">
              Applications to certificates on one record — for the people running the cohort, and the people inside it.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
              <a href="https://www.pathment.me/demo" className="btn btn-secondary">
                See a cohort
              </a>
              <a href="https://app.pathment.me/register" className="btn btn-primary">
                Start free
              </a>
            </div>
          </div>

          <div
            className="hero-in relative mx-auto mt-14 w-full max-w-[1120px] px-4 pb-0 sm:px-6"
            style={{ animationDelay: "120ms" }}
          >
            <ProductWindow
              title="Dev Weekends · Mentor cockpit"
              meta="32 mentees"
              src="/product/mentor-cockpit.png"
              alt="Pathment mentor cockpit with cohort stats, review queue and mentee attention signals"
            >
              <FloatCard dark className="absolute top-[104px] -left-3 hidden w-[228px] xl:block">
                <p className="mono text-[11px] tracking-[0.06em] text-[#3dbea8]">LIVE COHORT</p>
                <p className="mt-2 text-[14px] font-semibold tracking-[-0.02em] text-white">Angry Byte Clan 2026</p>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                  <div>
                    <dt className="stat text-[20px] text-white">1</dt>
                    <dd className="mt-1 text-[12px] font-medium text-[#a3acb8]">Awaiting review</dd>
                  </div>
                  <div>
                    <dt className="stat text-[20px] text-white">21</dt>
                    <dd className="mt-1 text-[12px] font-medium text-[#a3acb8]">Need attention</dd>
                  </div>
                  <div>
                    <dt className="stat text-[20px] text-white">2</dt>
                    <dd className="mt-1 text-[12px] font-medium text-[#a3acb8]">Roadblocks</dd>
                  </div>
                  <div>
                    <dt className="stat text-[20px] text-white">70%</dt>
                    <dd className="mt-1 text-[12px] font-medium text-[#a3acb8]">On-time</dd>
                  </div>
                </dl>
              </FloatCard>

              <FloatCard className="absolute right-5 bottom-8 hidden w-[212px] lg:block xl:right-8">
                <p className="text-[12px] font-medium text-[#8b95a5]">Next</p>
                <p className="mt-1 text-[14px] font-semibold tracking-[-0.02em] text-[#14171c]">Start weekly review</p>
                <p className="mt-2 text-[12px] leading-5 font-medium text-[#5f6978]">
                  11 mentees still need a first task.
                </p>
                <span className="btn btn-accent mt-3">Open queue</span>
              </FloatCard>
            </ProductWindow>
          </div>
        </div>
      </div>
    </section>
  );
}
