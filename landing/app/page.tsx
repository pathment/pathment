import { Chapters } from "@/components/chapters";
import { Header } from "@/components/header";
import { Hero } from "@/components/hero";
import { Close, Faq, Footer, Pricing, Problem, Proof, RecordChapter, Roles } from "@/components/sections";

export default function Page() {
  return (
    <div id="top">
      <Header />
      <main id="main-content">
        <Hero />
        <Proof />
        <Problem />
        <Chapters />
        <Roles />
        <RecordChapter />
        <Pricing />
        <Faq />
        <Close />
      </main>
      <Footer />
    </div>
  );
}
