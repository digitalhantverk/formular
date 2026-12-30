# CLAUDE.md

Kontext för Claude Code (och andra AI-assistenter) i det här repot. Läs `README.md` först.

## Vad det här är

Paketet `@digitalhantverk/formular`: formulär-Workern som Digital Hantverks sajter (portfolion
och kundsajterna) delar. Varje sajt har en tunn egen Worker med sin konfiguration. Repot och
paketet är publika med MIT-licens (ägarens beslut 2026-12-19, så att inga nycklar behövs) och
publiceras på npmjs.com med trusted publishing och staged publishing från `publish.yml`:
arbetsflödet köar versionen, och ägaren godkänner den på npmjs.com med tvåstegsverifiering.
Säkerheten får aldrig bygga på att koden är hemlig: allt som är hemligt eller sajtspecifikt står
i sajternas egna inställningar.

## Säkerhet först

- **Inget sparas och inget innehåll loggas.** `deps.log` får bara händelser, formulärets
  adress, fältnamn ur konfigurationen och Cloudflares felkoder. Aldrig värden, IP-adresser
  eller felmeddelanden.
- **Hellre stängt än öppet:** saknas en inställning skickas inget (503).
- **Allt som inte uttryckligen godkänns avvisas:** okända fält, dubbletter, filer, konstiga
  tecken. Lägg aldrig till en fälttyp eller inställning utan gränser och tester.
- **Inget besökaren skriver hamnar i en huvudrad** i mejlet, utom en kontrollerad
  e-postadress som svarsadress. Ämnet är fast per formulär.
- **Cloudflares testnycklar** godtas bara i torrläge.
- **Besökarnas uppgifter stannar i EU eller USA** (ägarens krav). Inga nya tjänster utan att
  underbiträdena är kontrollerade.

## Konventioner

- TypeScript-källkoden publiceras som den är (`exports: ./src/index.ts`); Wrangler bygger den
  i sajten. Inga beroenden vid körning.
- Ändra kontroller och tester tillsammans. Varje kontroll har ett elakt exempel i
  `tests/unit/attacks.test.ts`, gränsfall i `boundaries.test.ts` och en rad i
  `docs/sakerhet.md`. Täckningsgränserna (`vitest.config.ts`) och mutationsgränsen
  (`stryker.config.mjs`) sänks aldrig för att få grönt.
- **Arkitektur** (`docs/arkitektur.md`): tre lager, `domain/` (regler och värden),
  `application/` (användningsfallet `submitForm` och dess portar) och `adapters/` (HTTP och
  Cloudflare). Ett lager beror bara på lager innanför sig; ESLint stoppar brott. Lägg ny logik i
  rätt lager i stället för i `handler.ts`, och använd det gemensamma språket (Inskick,
  Svarsadress, Människokontroll, Brevlåda, Utfall).
- **Testdrivet:** skriv testet först och se det bli rött, sedan koden. Domänen testas utan
  omvärld, användningsfallet med låtsade portar (`fakeVerifier`, `fakeMailer` i
  `tests/helpers.ts`), adaptrarna var för sig och hela vägen genom `handleRequest`.
- Varje stopp i HTTP-skyddet (`Rejection`), varje utfall (`Outcome`) och oväntade fel
  (`crashed`) blir ett svar och högst en loggrad i `src/adapters/http/responses.ts`, och bara där.
- Nya tecken som ska stoppas läggs i `src/domain/unsafe.ts`, som används överallt.
- `example/` visar en sajts Worker och används av testerna. Håll den aktuell.
- Kommentarer och texter på svenska, kod på engelska.
- **Repot är publikt:** inga personnamn, privata adresser eller kunduppgifter i kod,
  dokumentation, exempel eller commit-meddelanden. Skriv "ägaren" om den som äger paketet.
- Ny version: semver, `CHANGELOG.md` (avsnitten Säkerhet, Brytande, Nytt, Rättat), tagg
  `vX.Y.Z` på `main` (arbetsflödet `publish.yml`), sedan ägarens godkännande på npmjs.com. En
  ny huvudversion behövs när en sajts konfiguration måste ändras; före 1.0.0 räcker en ny
  mellanversion (0.1 → 0.2). Regler för att uppgradera sajter står i README under "Uppgradera en
  sajt".
- Kör `npm run verify` och `npm run test:e2e` innan du säger att en ändring är klar.
- Actions i arbetsflödena låses till en commit (SHA) med versionen som kommentar.
- **Arbetsflöde:** gren → PR → CI → oberoende granskning → merge. Granskaren har inte
  skrivit koden och bedömer lösningen, säkerheten, testerna och dokumentationen (ägarens interna skill
  `granska-pr`). Pusha aldrig direkt till `main`.
  Merga aldrig med någon röd eller pågående kontroll (ägarens regel).
