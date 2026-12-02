import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";

export const metadata: Metadata = {
  title: "Privacy team-app",
  description: "Privacyverklaring van de team-app van Ruimingswerken Flakkee.",
};

export default function AppPrivacyPage() {
  return (
    <>
      <PageHeader eyebrow="Team-app" title="Privacy" intro="Wat de app bewaart en waarom." />
      <section className="bg-white">
        <div className="mx-auto max-w-3xl space-y-5 px-5 py-10 text-sm leading-relaxed text-steel-700 sm:px-6 sm:py-14">
          <p>
            De Ruimingswerken Flakkee-app is een interne app voor het team van Ruimingswerken Flakkee. De app is alleen te
            gebruiken met de teamcode en toont de teamplanning: klussen, afspraken en beschikbaarheid.
          </p>
          <h2 className="pt-2 text-base font-bold text-navy-900">Welke gegevens</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Je voornaam (je kiest jezelf uit de teamlijst) en je beschikbaarheid per dag.</li>
            <li>Klussen en afspraken die het team invult, met adres, klantnaam en eventueel telefoonnummer van de klant.</li>
            <li>Een pushtoken van je telefoon, zodat de app meldingen kan sturen, en je meldingsinstellingen.</li>
          </ul>
          <h2 className="pt-2 text-base font-bold text-navy-900">Waarvoor</h2>
          <p>
            Alleen voor het plannen van het werk binnen het team. Er is geen tracking, geen reclame en er
            worden geen gegevens verkocht of gedeeld met derden. Meldingen lopen via Apple (iPhone) en
            Google (Android).
          </p>
          <h2 className="pt-2 text-base font-bold text-navy-900">Bewaren en verwijderen</h2>
          <p>
            De gegevens staan op de server van de website. Uitloggen in de app verwijdert het pushtoken.
            Wil je dat iets wordt verwijderd? Mail naar info@ruimingswerkenflakkee.nl.
          </p>
        </div>
      </section>
    </>
  );
}
