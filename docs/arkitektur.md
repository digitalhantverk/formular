# Arkitektur

Paketet är litet, men det tar emot text från vem som helst på internet och skickar den vidare
som mejl. Koden ska därför vara lätt att läsa, svår att ändra fel i och enkel att testa. Den är
uppdelad i tre lager efter Clean Architecture, i lagom dos: bara de delar som gör koden
tydligare och säkrare, inget ramverk.

## Lagren

```
            ┌──────────────────────────────────────────────┐
            │ adapters/   HTTP och Cloudflare              │
            │   ┌──────────────────────────────────────┐   │
            │   │ application/   användningsfallet     │   │
            │   │   ┌──────────────────────────────┐   │   │
            │   │   │ domain/   regler och värden  │   │   │
            │   │   └──────────────────────────────┘   │   │
            │   └──────────────────────────────────────┘   │
            └──────────────────────────────────────────────┘
                index.ts: paketets gränssnitt (createFormWorker)
```

**Beroenderegeln:** ett lager får bara bero på lager innanför sig. Domänen vet inget om HTTP,
Cloudflare eller miljövariabler, och användningsfallet känner bara domänen och sina portar.
ESLint stoppar brott mot regeln (`eslint.config.js`) med tillåtelselistor: domänen får bara
importera från `./`, användningsfallet bara från `./` och `../domain/`. Paket, dynamiska
importer, vägar som tar sig ut igen med `..` och omvärlden (`fetch`, `console`, `crypto`,
även via `globalThis`, samt `Date.now`, `Math.random` och timers) stoppas också i de inre
lagren.

| Lager        | Fil                       | Ansvar                                                                         |
| ------------ | ------------------------- | ------------------------------------------------------------------------------ |
| domain/      | `form-config.ts`          | Formulärens konfiguration och kontrollen av den (`validateConfig`)             |
|              | `submission.ts`           | Inskicket: fälten kontrollerade mot konfigurationen (`parseSubmission`)        |
|              | `email-address.ts`        | Värdeobjektet e-postadress (`normalizeEmail`)                                  |
|              | `punycode.ts`             | Avkodning av internationella domäner (`decodePunycode`)                        |
|              | `text.ts`, `unsafe.ts`    | Text från besökaren: normaliserad, utan farliga tecken                         |
|              | `calendar.ts`             | Datum och dagens datum i en tidszon                                            |
|              | `client-error.ts`         | Felrapporten från webbläsaren: bara fasta koder (`parseClientError`)           |
|              | `message.ts`              | Meddelandet till ägaren (ämne, text, svarsadress)                              |
| application/ | `ports.ts`                | Vad användningsfallet behöver av omvärlden: människokontroll, brevlåda, klocka |
|              | `submit-form.ts`          | Användningsfallet: inskick → utfall                                            |
| adapters/    | `http/handler.ts`         | Anropet: adress, metod, ursprung, hastighetsgräns, storlek                     |
|              | `http/responses.ts`       | Varje stopp, utfall och oväntat fel blir ett svar och högst en loggrad         |
|              | `http/body.ts`            | Läser kroppen med en hård storleksgräns                                        |
|              | `cloudflare/settings.ts`  | Miljön (vars, hemligheter, bindningar) blir färdiga inställningar, eller null  |
|              | `cloudflare/turnstile.ts` | Turnstile som människokontroll                                                 |
|              | `cloudflare/email.ts`     | Cloudflares mejltjänst som brevlåda                                            |
|              | `cloudflare/env.ts`       | Typerna för Cloudflares bindningar                                             |

## Ett inskicks väg

1. `handler.ts` stoppar det som inte ska in innan något dyrt görs: fel adress eller metod,
   saknade inställningar, fel ursprung eller innehållstyp, för många anrop, för stor kropp.
   Det är HTTP-skydd och hör därför hemma i adaptern. Varje stopp är en `Rejection`, som
   `reject` gör om till ett svar och högst en loggrad (fel adress och metod loggas inte, det är
   robotar som letar). Därefter kopplar `useCaseContext` ihop
   användningsfallet med Turnstile och mejltjänsten.
2. `submitForm` kontrollerar fälten och fällan (billigt, inget nätverk), sedan biljetten hos
   människokontrollen, och mejlar bara om allt gått igenom. Det returnerar ett `Outcome`, aldrig
   ett HTTP-svar.
3. `respond` gör om utfallet till ett allmänt hållet svar och en loggrad. Ett oväntat fel (en
   bugg) fångas i `index.ts` och blir ett svar i `crashed`. Att varje stopp och utfall har
   exakt en gren i en `switch` i `responses.ts` gör det lätt att se, och testa, att
   inget besökaren skrivit loggas. Där står också varje händelses nivå (`LEVELS`).

En **felrapport** från webbläsaren går genom samma skydd (`admit` i `handler.ts`) men med egna
räknare och en mindre storleksgräns. Sedan prövar `parseClientError` den, och `noted` loggar den.
Den når aldrig användningsfallet, eftersom inget ska skickas.

## Gemensamt språk

Samma ord används i koden, dokumentationen och samtalen (DDD:s "ubiquitous language"):

| Ord               | I koden             | Betyder                                                         |
| ----------------- | ------------------- | --------------------------------------------------------------- |
| Formulär          | `FormConfig`        | En adress, en åtgärd, ett fast ämne och fälten                  |
| Fält              | `FieldConfig`       | En typ med gränser: text, flerradstext, e-post, telefon, datum… |
| Inskick           | `Submission`        | Det besökaren skickade, kontrollerat                            |
| Svarsadress       | `replyTo`           | Besökarens kontrollerade e-postadress, det enda i en huvudrad   |
| Fälla             | `_gotcha`, honeypot | Ett dolt fält som bara bottar fyller i                          |
| Biljett           | `token`             | Turnstiles bevis på att en människa fyllde i formuläret         |
| Människokontroll  | `HumanVerifier`     | Den som prövar biljetten (i dag Turnstile)                      |
| Brevlåda          | `Mailer`            | Den som skickar meddelandet (i dag Cloudflares mejltjänst)      |
| Torrläge / skarpt | `mode`, `Delivery`  | Allt kontrolleras, men bara skarpt läge skickar                 |
| Felrapport        | `ClientError`       | En fast kod för något som gick fel i besökarens webbläsare      |
| Utfall            | `Outcome`           | Hur ett inskick slutade                                         |

## Medvetet utelämnat

- **DDD:s taktiska mönster** (aggregat, repositories, domänhändelser) passar inte: inget sparas,
  inget har en identitet som lever vidare, och det finns inga regler mellan flera objekt.
  Värdeobjekt (e-postadress, inskick) och ett gemensamt språk räcker.
- **Klasser och en DI-container:** portarna är vanliga gränssnitt, och adaptrarna skapas med
  funktioner. Miljön kommer med varje anrop, så adaptrarna kopplas ihop per anrop i `useCaseContext` (`handler.ts`).
- **Helt fri från webben:** domänen tar emot `FormData` (en webbstandard, och kontrollen att
  inget fält är en fil är en säkerhetskontroll) och känner Turnstiles fältnamn
  `cf-turnstile-response` som reserverat. Att abstrahera bort dem skulle ge mer kod utan att
  göra något säkrare.
- **En port för hastighetsgränsen:** den är HTTP-skydd före användningsfallet och används bara
  i adaptern. Cloudflares bindning har redan ett litet gränssnitt (`RateLimit`).

## Testdrivet

Arbetsgången för en ändring: skriv testet först och se det bli rött, skriv koden tills det blir
grönt, städa. Testerna speglar lagren:

| Nivå            | Filer                                                                      | Testar                                           |
| --------------- | -------------------------------------------------------------------------- | ------------------------------------------------ |
| Domän           | `fields.test.ts`, `config.test.ts`, `client-error.test.ts`, `fuzz.test.ts` | Regler och gränser, utan omvärld                 |
| Användningsfall | `submit-form.test.ts`                                                      | Ordningen och utfallen, med låtsade portar       |
| Adaptrar        | `settings.test.ts`, `mailer.test.ts`, `responses.test.ts`                  | Översättningen till och från Cloudflare och HTTP |
| Hela vägen      | `handler.test.ts`, `attacks.test.ts`, `boundaries.test.ts`                 | Paketets gränssnitt, angrepp och gränsfall       |
| Riktig miljö    | `tests/worker/`, `tests/e2e/`                                              | workerd och en riktig webbläsare                 |

Testerna på hela vägen går genom `handleRequest` och bryr sig inte om hur koden inuti är
uppdelad. De skrevs före uppdelningen i lager och gick igenom efter den med bara nya
importvägar, så de fungerar som skyddsnät när koden byggs om.

## Så utökar du

- **En ny fälttyp:** typen och gränserna i `domain/form-config.ts` (med kontroll i
  `validateConfig`), kontrollen av värdet i `domain/submission.ts`. Tester i `config.test.ts`,
  `fields.test.ts`, ett elakt exempel i `attacks.test.ts`, gränsfall i `boundaries.test.ts` och
  en rad i `docs/sakerhet.md`.
- **En annan människokontroll eller mejltjänst:** en ny adapter som uppfyller `HumanVerifier`
  eller `Mailer`, och ett val i `useCaseContext` (`handler.ts`). Användningsfallet och domänen ändras inte.
  Tjänsten måste drivas och lagra data i EU eller USA.
