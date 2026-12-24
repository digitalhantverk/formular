# formular

Återanvändbar formulär-Worker för Digital Hantverks sajter. Den tar emot formulär,
kontrollerar dem (ursprung, hastighetsgräns, fält, Cloudflare Turnstile) och mejlar dem via
Cloudflares mejltjänst. Inget sparas, och ingen tredje part utöver Cloudflare är inblandad.

Varje sajt har en liten egen Worker som beskriver sina formulär och importerar resten härifrån:

```ts
// workers/formular/src/index.ts i sajtens repo
import { createFormWorker } from '@digitalhantverk/formular';

export default createFormWorker({
  forms: [
    {
      path: '/api/kontakt',
      action: 'kontakt',
      subject: 'Ny förfrågan från hemsidan',
      fields: {
        name: { type: 'text', label: 'Namn', required: true, maxLength: 100 },
        email: { type: 'email', label: 'E-post', required: true, replyTo: true },
        message: { type: 'textarea', label: 'Meddelande', required: true, maxLength: 5000 },
      },
    },
  ],
});
```

Adresser, mottagare och hastighetsgränser står i sajtens `wrangler.jsonc`, och Turnstiles
hemliga nyckel är en hemlighet i Cloudflare. Ett komplett exempel med ett kontaktformulär och en
tårtbeställning finns i [`example/`](example/).

```text
webbläsaren ──POST /api/kontakt──▶ sajten ──service binding──▶ sajtens formulär-Worker
 (formulär + Turnstile)          (Pages-funktion                  (det här paketet)
                                  eller Worker)                        │
                                                                       ├─▶ Turnstile (Siteverify)
                                                                       └─▶ Cloudflares mejltjänst ─▶ inkorgen
```

## Kontrollerna

Inget mejlas förrän alla har gått igenom. Fallerar en, skickas ingenting.

1. **Adress och metod:** bara formulärens egna adresser, bara `POST`.
2. **Inställningarna:** saknas något (nyckel, adresser, hastighetsgräns, eller i skarpt läge
   mejlbindning, avsändare och mottagare) svarar Workern 503 och skickar inget.
3. **Ursprung:** `Origin` måste vara samma adress som anropet och stå i `ALLOWED_ORIGINS`.
   Förhandsvisningar och andra sajter avvisas. `Sec-Fetch-Site` måste vara `same-origin` när
   webbläsaren skickar den. Bara `multipart/form-data` och urlencoded godtas.
4. **Hastighetsgräns:** först per besökare (IP-adressen är bara en nyckel i Cloudflares räknare
   och sparas inte), sedan för alla tillsammans. Räknas per Cloudflare-datacenter och är
   ungefärlig.
5. **Storlek och fälten:** högst 32 kB (ställbart 1–64 kB). Bara fälten i konfigurationen, inga
   dubbletter, inga filer, maxlängder per typ, inga kontroll-, riktnings- eller osynliga tecken.
   E-postadresser kontrolleras strikt eftersom en av dem kan bli svarsadress. Fällan
   (`_gotcha`) ger ett vanligt svar men skickar inget.
6. **Turnstile:** biljetten kontrolleras hos Cloudflare: godkänd, rätt värdnamn, formulärets
   egen åtgärd (`action`), högst 5 minuter gammal, bara en gång (idempotensnyckel). Svarar inte
   Cloudflare försöker Workern en gång till och skickar annars inget.

Mejlet är ren text med formulärets fasta ämnesrad. Besökarens uppgifter står bara i
brödtexten, utom en kontrollerad adress som blir svarsadress. Vad som loggas står under
[Loggarna](#loggarna).

Svaren är JSON: `{ ok: true }`, `{ ok: true, dryRun: true }` eller `{ ok: false, error }`, där
`error` är `not_found`, `method`, `forbidden`, `unsupported`, `too_large`, `rate_limited`,
`invalid` (med `field`: fältets namn, `unknown` eller `turnstile`), `turnstile` eller
`unavailable`.

## Konfigurationen

Konfigurationen kontrolleras när Workern startar. Är den fel kastas `FormConfigError`, så att
Workern inte går att publicera med fel inställningar (även `wrangler deploy --dry-run` fångar
det).

| Formulär       | Krav                                                                       |
| -------------- | -------------------------------------------------------------------------- |
| `path`         | `/api/namn` (gemener, siffror, bindestreck), unik                          |
| `action`       | Turnstile-åtgärden, samma som `data-action` i formuläret                   |
| `subject`      | ämnesraden, högst 150 tecken                                               |
| `fields`       | 1–30 fält, i den ordning de ska stå i mejlet; nyckeln är `name`-attributet |
| `maxBodyBytes` | valfri, 1024–65536 (standard 32768)                                        |

`clientErrorPath` (valfri) är adressen dit sajtens skript rapporterar fel i webbläsaren, se
[Fel i besökarens webbläsare](#fel-i-besökarens-webbläsare). Den har samma form som `path`.
`timeZone` (standard `Europe/Stockholm`) gäller datumfälten. Fältnamn får bara ha a–z, 0–9
och `_`; `_gotcha` och `cf-turnstile-response` är reserverade.

| Typ        | Inställningar                  | Godtas                                                 |
| ---------- | ------------------------------ | ------------------------------------------------------ |
| `text`     | `maxLength` (1–500)            | en rad text                                            |
| `textarea` | `maxLength` (1–10 000)         | flera rader; kontroll- och riktningstecken tas bort    |
| `email`    | `replyTo` (högst ett fält)     | en enda adress; domäner med å, ä, ö görs om till ASCII |
| `tel`      |                                | siffror, mellanslag och `+ ( ) - .`, högst 30 tecken   |
| `date`     | `minDaysAhead`, `maxDaysAhead` | ÅÅÅÅ-MM-DD, ett datum som finns, inom gränserna        |
| `select`   | `options` (1–50 val)           | exakt ett av valen                                     |
| `number`   | `min`, `max` (heltal)          | ett heltal inom gränserna                              |
| `checkbox` |                                | `on` eller inget; står som Ja/Nej i mejlet             |

Alla typer har `label` (rubriken i mejlet, högst 60 tecken) och `required`. Sätt samma gränser i
sajtens HTML-formulär (`maxlength`, `required`, `min`, `max`) för besökarens skull; det är
Workern som bestämmer.

## Inställningar i sajtens wrangler.jsonc

| Namn                     | Var                        | Exempel                                                                 |
| ------------------------ | -------------------------- | ----------------------------------------------------------------------- |
| `MODE`                   | `vars`                     | `dry-run` (standard) eller `send`                                       |
| `ALLOWED_ORIGINS`        | `vars`                     | `https://exempel.se` (kommaseparerat)                                   |
| `TURNSTILE_HOSTNAMES`    | `vars`                     | `exempel.se`                                                            |
| `SITE_NAME`              | `vars`                     | `Exempelsajten` (avsändarnamnet)                                        |
| `MAIL_FROM`, `MAIL_TO`   | `vars`                     | bara i skarpt läge                                                      |
| `TURNSTILE_SECRET_KEY`   | **hemlighet** i Cloudflare | aldrig i koden                                                          |
| `RL_CLIENT`, `RL_GLOBAL` | `ratelimits`               | `namespace_id` unikt per sajt i kontot                                  |
| `EMAIL`                  | `send_email`               | låst med `allowed_sender_addresses` och `allowed_destination_addresses` |

Se [`example/wrangler.jsonc`](example/wrangler.jsonc). Workern ska inte ha någon egen adress
(`workers_dev: false`, `preview_urls: false`) och Cloudflares automatiska anropsloggar ska vara
avstängda (`invocation_logs: false`), eftersom de innehåller IP-adresser. Sätt också
`redact_query_string: true`: Cloudflare sparar adressen med varje loggrad, och det som står efter
frågetecknet kan annars innehålla vad som helst.

### Lägen

| `MODE`    | Vad händer                                                                      |
| --------- | ------------------------------------------------------------------------------- |
| `dry-run` | Allt kontrolleras, inget skickas. Cloudflares testnycklar för Turnstile godtas. |
| `send`    | Mejlar på riktigt. Kräver `EMAIL`, `MAIL_FROM`, `MAIL_TO` och en riktig nyckel. |

**Demosajter** som aldrig ska skicka något får ingen `send_email`-bindning alls. Då kan Workern
inte mejla ens om `MODE` sätts till `send` av misstag.

## Loggarna

Varje inskick och varje stopp blir högst en rad i Cloudflares logg, som JSON med fältet `event`.
Raden innehåller bara händelsen, formulärets adress, namnet på ett felaktigt fält, felkoder,
platsen i koden vid ett oväntat fel och anropets `cf-ray`. Aldrig något besökaren skrivit,
IP-adresser eller felmeddelanden. Fel adress och fel metod loggas inte.

| Nivå    | Betyder                             | Händelser (`event`)                                                                                                                                                                               |
| ------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `info`  | Som det ska                         | `sent`, `dry-run`                                                                                                                                                                                 |
| `warn`  | Stoppat, eller besökarens problem   | `invalid`, `honeypot`, `turnstile-rejected`, `forbidden-origin`, `forbidden-fetch-site`, `unsupported`, `rate-limited`, `too-large`, `unreadable`, `client-error`, `invalid-client-error`         |
| `error` | Fel hos sajten eller hos Cloudflare | `not-configured`, `missing-client-ip`, `turnstile-unavailable` (även fel hemlig nyckel: `codes` är då `invalid-input-secret`), `send-failed`, `error` (en bugg: `type` och `at`, platsen i koden) |

En enstaka rad på nivån `warn` är normal. Många på kort tid kan betyda att sajtens eget formulär
är trasigt.

### Fel i besökarens webbläsare

Går något fel innan formuläret når Workern syns det inte i loggarna. Därför kan sajtens skript
skicka en fast felkod till `clientErrorPath`:

```ts
const body = new URLSearchParams({ form: '/api/kontakt', code: 'turnstile-load' });
void fetch('/api/formularfel', { method: 'POST', body, keepalive: true }).catch(() => {});
```

| `code`            | När                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `turnstile-load`  | Turnstiles skript gick inte att ladda                                                                    |
| `turnstile-error` | Turnstile gav ett fel. Skicka gärna med `turnstile`, den sexsiffriga felkoden från dess `error-callback` |
| `no-response`     | Inskicket fick inget svar                                                                                |
| `bad-response`    | Svaret var inte det väntade                                                                              |

Workern godtar bara de här koderna och formulärens egna adresser, från sajten själv, och räknar
rapporterna för sig i hastighetsgränsen så att de inte tar av formulärens utrymme. Svaret är
`{ ok: true }`. Skicka varje kod högst en gång per sidvisning och bry dig inte om svaret.
En rapport kan förfalskas av vem som helst, så den loggas som `warn` och är en ledtråd, inget
bevis. Saknar besökaren nät kommer den inte fram.

## Använda paketet i en sajt

Sajten måste lämna **besökarens eget anrop** vidare till formulär-Workern (t.ex.
`env.FORMULAR.fetch(request)` i en Pages-funktion), inte bygga ett nytt. Annars försvinner
`Origin` och `CF-Connecting-IP`. Saknas IP-adressen loggar Workern `missing-client-ip` och
svarar 503, eftersom alla besökare annars skulle dela på samma hastighetsgräns.

Paketet ligger publikt på [npmjs.com](https://www.npmjs.com/package/@digitalhantverk/formular)
med MIT-licens. Det är TypeScript-källkod som Wrangler bygger tillsammans med sajtens Worker;
inget byggsteg och ingen nyckel behövs.

1. Ge Workern en egen mapp med egen `package.json`, så att Workerns beroenden inte blandas med
   sajtens.
2. `npm install @digitalhantverk/formular@0.4.0 --save-exact`. Lås versionen och uppdatera med
   flit.
3. `npm audit signatures` kontrollerar att registrets signaturer och ursprungsuppgifterna
   (provenance) är giltiga. Vilket repo och arbetsflöde som byggde versionen står under
   **Provenance** på paketets sida på npmjs.com; där ska det stå `digitalhantverk/formular` och
   `.github/workflows/publish.yml`.

**Samma gränser i sajtens formulär.** Sajten kan importera sin egen konfiguration och
`FIELD_LIMITS` (telefonens mönster och längd, e-postadressens längd) och sätta `maxlength`,
`pattern` och `required` därifrån, så att webbläsaren och servern är överens om längderna och
telefonens mönster. E-postadressen kontrolleras hårdare på servern (t.ex. krävs en toppdomän). Svaret
från Workern har typen `FormResponse` (`{ ok: true, dryRun? }` eller
`{ ok: false, error, field? }`), där `field` säger vilket fält som var fel.

## Utveckling

```sh
npm ci
npm run verify          # format, lint, typkontroll, tester med täckning och bygge av exempel-Workern
npm test                # Vitest: tests/unit (även angrepp och slumptester) och tests/worker (workerd)
npm run test:e2e        # Playwright: riktig webbläsare mot exempel-Workern
npm run test:mutation   # Stryker: mutationstester (några minuter)
npm run check:example   # Wrangler bygger exempel-Workern utan att publicera
```

Testerna behöver inget nät: Turnstile fångas och inget mejl skickas. Lokalt med en
förinstallerad Chromium: `PW_CHROMIUM=/sökväg/till/chromium npm run test:e2e`.

Hot, skydd, tester och pipeline står i [docs/sakerhet.md](docs/sakerhet.md). Lagren,
ordlistan och hur paketet utökas står i [docs/arkitektur.md](docs/arkitektur.md).

## Ny version

Före 1.0.0 kan varje ny mellanversion (0.1 → 0.2) bryta. Från 1.0.0 bryter bara en ny
huvudversion. Se `CHANGELOG.md` för hur ändringar och säkerhetsfixar märks.

1. Ändra i en PR, med tester. Uppdatera `version` i `package.json` och `CHANGELOG.md`.
2. När PR:en är mergad och allt är grönt: skapa en release på `main` med versionen som tagg,
   t.ex. `v0.2.1`. Arbetsflödet **Publicera** kontrollerar att taggen stämmer och ligger på
   `main`, kör alla kontroller och lägger versionen i kö på npmjs.com (`npm stage publish`).
3. **Godkänn versionen:** npmjs.com → paketet → fliken **Staged Packages** (eller
   `npm stage list @digitalhantverk/formular` och `npm stage view <id>`). Kontrollera att versionen
   stämmer med releasen, och godkänn med **Approve** och tvåstegsverifiering
   (eller `npm stage approve <id>`). Först då blir versionen synlig och får taggen `latest`.
   Stämmer något inte: **Reject** (`npm stage reject <id>`).
4. Uppdatera sajterna en i taget, med egen PR och grön CI. En säkerhetsfix ska ut till alla
   sajter inom 7 dagar.

### Inställningarna för publiceringen (gjorda en gång)

Paketet ligger i npm-organisationen `digitalhantverk` (namnrymden `@digitalhantverk`) och
byggs från det publika repot `digitalhantverk/formular`. Version 0.2.0 publicerades med en
engångsnyckel, eftersom trusted publishing bara kan ställas in för ett paket som redan finns.
Därefter gäller det här, och det ska stå kvar så:

1. **npm-organisationen:** kontot som publicerar är **Owner** i organisationen `digitalhantverk`
   på npmjs.com och har tvåstegsverifiering påslagen.
2. **Repot på GitHub:** Settings → Advanced Security (hette tidigare Code security):
   **Dependency graph** (jobbet `dependency-review` i `codeql.yml` fallerar med "Forbidden"
   utan den), **Dependabot alerts**, **Private vulnerability reporting** (`SECURITY.md`
   hänvisar dit), **Secret scanning** och **Push protection** påslagna. Settings → Actions →
   General → Approval for running fork pull request workflows: **Require approval for all
   external contributors**, så att ingen utomstående PR kör arbetsflöden utan att ägaren tittat
   på den.
3. **Miljön `npm`:** Settings → Environments → `npm` → Deployment branches and tags → Selected
   branches and tags → bara taggmönstret `v*`. Då kan bara en versionstagg köra publiceringen.
   **Required reviewers** behövs inte när versionerna godkänns på npmjs.com, men kan läggas till
   som ett extra steg.
   Ingen hemlighet i miljön (engångsnyckeln `NPM_BOOTSTRAP_TOKEN` är borttagen, även på
   npmjs.com).
4. **Trusted Publisher:** paketet på npmjs.com → **Settings** → **Trusted Publisher** → GitHub
   Actions: Organization or user `digitalhantverk`, Repository `formular`, Workflow filename
   `publish.yml`, Environment name `npm`. Under Allowed actions är **Allow npm publish** och
   **Allow npm dist-tag** urbockade, så att arbetsflödet bara kan köa versioner
   (`npm stage publish` är alltid tillåtet). Under Permissions ska det bara stå
   `npm stage publish`. Det är det egentliga skyddet: en tagg kan peka på vilken commit som
   helst, och då körs den committens `publish.yml`, men den kan bara köa en version. npm kontrollerar inställningen först vid
   publiceringen, och en ny inställning som inte har använts inom 2 dagar slutar gälla (ta då
   bort den och skapa en ny, och släpp en version samma dag).
5. **Publishing access:** samma sida → **Require two-factor authentication and disallow
   tokens**. Ingen nyckel kan publicera, och varje version kräver ägarens godkännande med
   tvåstegsverifiering.

### Uppgradera en sajt (även för AI-agenter)

- Läs `CHANGELOG.md` för alla versioner mellan den sajten har och den nya.
- **Samma huvudversion** (eller 0.1.0 → 0.1.x): uppgradera i en egen PR och merga när all CI,
  även Cloudflares bygge, är grön.
- **Ny huvudversion** (eller 0.x → 0.y): gör PR:en och följ avsnittet Brytande, men merga först
  efter ägarens OK.
- Hoppa aldrig över en huvudversion i ett steg, och ändra inte sajtens konfiguration för att få
  testerna gröna utan att CHANGELOG säger att det behövs.
