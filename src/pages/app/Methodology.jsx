import React, { useState } from 'react';
import './workDesign.css';
export const sources = [
  ['Ravid et al. · Electronic performance monitoring', 'https://doi.org/10.1111/peps.12514'],
  ['Detert & Edmondson · Implicit voice theories', 'https://doi.org/10.5465/amj.2011.61967925'],
  ['Yang et al. · Remote work and collaboration', 'https://doi.org/10.1038/s41562-021-01196-4'],
  ['Bakker & Demerouti · Job demands and resources', 'https://pubmed.ncbi.nlm.nih.gov/27732008/'],
  ['Aust et al. · Organisational interventions', 'https://doi.org/10.5271/sjweh.4097'],
  ['Burr et al. · COPSOQ III', 'https://doi.org/10.1016/j.shaw.2019.10.002'],
  ['After-hours communication and psychological detachment', 'https://doi.org/10.1002/hrm.22240'],
  ['HSE · Management Standards', 'https://www.hse.gov.uk/stress/standards/'],
  [
    'EU-OSHA · Psychosocial risks',
    'https://oshwiki.osha.europa.eu/en/themes/interventions-prevent-and-manage-psychosocial-risks-and-work-related-stress',
  ],
  [
    'BMJ Quality & Safety · Statistical process control',
    'https://qualitysafety.bmj.com/content/24/12/748',
  ],
  ['GDPR', 'https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/'],
  [
    'Microsoft · Viva Insights privacy settings',
    'https://learn.microsoft.com/en-us/viva/insights/advanced/setup-maint/privacy-settings',
  ],
];
export default function Methodology() {
  const [et, set] = useState(new URLSearchParams(location.search).get('lang') === 'et'),
    t = (en, ee) => (et ? ee : en);
  return (
    <main className="wd wd-method" lang={t('en', 'et')}>
      <header className="wd-between">
        <a href="/">SignalTrue</a>
        <button onClick={() => set(!et)}>{t('Eesti', 'English')}</button>
      </header>
      <h1>{t('How we review work patterns', 'Kuidas hindame töökorraldust')}</h1>
      <p>
        {t(
          'Version 5 is an optional pilot. The aim is to identify a process worth discussing with the team. No employee receives a performance score.',
          'Versioon 5 on vabatahtlik katseprojekt. Eesmärk on leida, millist töökorralduse küsimust tiimiga arutada. Töötaja tulemuslikkust ei hinnata.'
        )}
      </p>
      <a href={'/work-design-example?lang=' + t('en', 'et')}>
        {t('Explore an example', 'Vaata näidist')}
      </a>
      <h2>{t('What do we count?', 'Mida loendame?')}</h2>
      <p>
        {t(
          'Approved connectors provide event times, durations, source and identifiers for matching and deduplication. Email and conversation identifiers are hashed. This review does not use email subjects, message content or attachments. Received mail is counted separately and excluded from activity.',
          'Heakskiidetud ühenduste kaudu saame sündmuste ajad, kestused, allika ning vastavuse ja korduste kontrolliks vajalikud tunnused. Kirjade ja vestluste tunnustest tehakse räsi. Ülevaates ei kasutata kirjade pealkirju, sõnumite sisu ega manuseid. Saabunud kirju loendatakse eraldi ja need ei lähe tegevusena arvesse.'
        )}
      </p>
      <p>
        {t(
          'Overlapping meetings occupy time once per person. Tentative meetings count. Known cancellations, declines, appointments and all-day events are excluded. By default a short gap is at most five minutes and a long free interval is at least 60 minutes during agreed hours. Older reports use a 90-minute definition. Calendar entries cannot show attendance, concentration or productivity.',
          'Kattuvat aega arvestatakse inimese kohta üks kord. Esialgsed koosolekud lähevad arvesse. Teadaolevad tühistamised, keeldumised, isiklikud ajabroneeringud ja kogu päeva sündmused jäävad välja. Vaikimisi on lühike paus kuni viis minutit ja pikem koosolekuteta aeg vähemalt 60 minutit kokkulepitud tööajal. Varasemates aruannetes oli piir 90 minutit. Kalender ei näita osalemist, keskendumist ega töö tulemuslikkust.'
        )}
      </p>
      <h2>{t('How is change detected?', 'Kuidas muutust märgatakse?')}</h2>
      <p>
        {t(
          'We compare completed local weeks with the median of 8 to 12 comparable earlier weeks. We check the size of the change, typical variation and whether it repeated in at least two of the latest three weeks. The starting coverage threshold is 80% of eligible people with successful collection. A change of people, schedules or sources can restart the comparison. Missing data stays blank.',
          'Võrdleme lõppenud kohalikke nädalaid 8 kuni 12 varasema võrreldava nädala mediaaniga. Arvestame muutuse suurust, tavapärast kõikumist ning kordumist vähemalt kahel nädalal viimasest kolmest. Esialgne kaetuse piir on 80% rühma liikmetest, kelle andmete kogumine õnnestus. Muutus koosseisus, tööajas või allikates võib võrdluse katkestada. Puuduvad andmed jäävad tühjaks.'
        )}
      </p>
      <p>
        {t(
          'These experimental rules cannot diagnose burnout, predict resignation or establish safety. Evening messages may reflect flexible hours. Ask the team and record other explanations. Mark misleading findings in the review. Compare the next two and four weeks against a fixed earlier period. Seasonal effects or a return to usual levels can also explain a change.',
          'Katselised reeglid ei diagnoosi läbipõlemist, prognoosi lahkumist ega tõenda ohutust. Õhtused sõnumid võivad sobida paindliku tööajaga. Küsi tiimilt selgitusi ja märgi eksitavad tähelepanekud hindamisel ära. Võrdle kaht ja nelja järgnevat nädalat fikseeritud varasema ajaga. Muutust võivad selgitada ka hooajalisus või naasmine tavapärase taseme juurde.'
        )}
      </p>
      <h2>{t('Access and your choices', 'Ligipääs ja sinu õigused')}</h2>
      <p>
        {t(
          'Managers can see their authorised teams. HR and leadership see approved groups. The default minimum is ten contributors. A documented privacy review is required for exceptions, with an absolute minimum of five. We suppress concentrated cells and avoid overlapping views. These safeguards cannot guarantee anonymity.',
          'Juht näeb talle määratud tiime. Personalijuht ja juhtkond näevad heakskiidetud rühmi. Vaikimisi on alampiir kümme inimest. Erand vajab dokumenteeritud privaatsushinnangut ja piir on alati vähemalt viis. Peidame liiga ühe inimese keskseid tulemusi ja väldime kattuvaid vaateid. Need meetmed ei taga anonüümsust.'
        )}
      </p>
      <p>
        {t(
          'V5 collection receipts expire after 15 days, weekly summaries after 275 days and reviews after one year. Source records follow the organisation’s separate retention terms. Contact your employer’s data protection contact or HR for the applicable basis, access, objection, correction or deletion. Raise concerns privately. Never put personal or health details in the review.',
          'V5 kogumiskinnitused aeguvad 15 päevaga, nädalakoondid 275 päevaga ja hinnangud aastaga. Algandmetele kehtivad organisatsiooni eraldi säilitustähtajad. Õigusliku aluse, andmetega tutvumise, vastuväidete, parandamise või kustutamise küsimustes pöördu tööandja andmekaitsespetsialisti või personalijuhi poole. Aruta muresid privaatselt. Ära lisa hinnangusse isiku- ega terviseandmeid.'
        )}
      </p>
      <h2>{t('Background reading', 'Taustamaterjalid')}</h2>
      <p>
        {t(
          'These sources inform the questions, privacy choices and evaluation approach. SignalTrue thresholds and product outcomes remain unvalidated.',
          'Need allikad on küsimuste, privaatsusmeetmete ja hindamise lähtekoht. SignalTrue piirmäärade ja tulemuste paikapidavust pole veel tõendatud.'
        )}
      </p>
      <ul>
        {sources.map(([name, url]) => (
          <li key={url}>
            <a href={url}>{name}</a>
          </li>
        ))}
      </ul>
    </main>
  );
}
