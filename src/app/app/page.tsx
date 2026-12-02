import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import { AppDownload } from "@/components/planning/AppDownload";

export const metadata: Metadata = {
  title: "RF Team-app",
  robots: { index: false, follow: false },
};

export default function AppPage() {
  return (
    <>
      <PageHeader
        eyebrow="Intern"
        title="RF Team-app"
        intro="De planning op je telefoon. Alleen voor het team."
      />
      <section className="bg-steel-50">
        <div className="mx-auto max-w-container px-5 py-10 sm:px-6 sm:py-14">
          <AppDownload />
        </div>
      </section>
    </>
  );
}
