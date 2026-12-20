# Säkerhet: hot, skydd och tester

Varje rad är något en angripare kan prova, hur paketet stoppar det och vilka tester som visar
att det fungerar. Testerna ligger i `tests/`: `unit/attacks.test.ts` (A), `unit/fuzz.test.ts`
(F), `unit/boundaries.test.ts` (B), `unit/handler.test.ts` (H), `unit/config.test.ts` (C),
`unit/fields.test.ts` (Fä), `worker/` (W, workerd) och `e2e/` (E, riktig webbläsare). Lagren
testas också var för sig: `unit/submit-form.test.ts` (ordningen: inget mejl efter en stoppad
kontroll), `unit/settings.test.ts` (saknade inställningar), `unit/mailer.test.ts` (bara
Cloudflares felkoder loggas) och `unit/responses.test.ts` (varje stopp, utfall och oväntat fel
blir ett svar och högst en loggrad, utan besökarens text).

| Angrepp                                                                                                                                                       | Skydd                                                                                                                                                                                                                                                   | Tester                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Formulär eller `fetch` från en annan sajt (CSRF)                                                                                                              | `Origin` måste vara samma adress som anropet och stå i `ALLOWED_ORIGINS`; `Sec-Fetch-Site` måste vara `same-origin` om den finns; `text/plain` och JSON avvisas                                                                                         | A, F (slumpade ursprung), H, W, E (formulär, no-cors-fetch, JSON, sandlådad iframe) |
| Snarlika ursprung (`…pages.dev.ond.example`, `@`, port, http, null, förhandsvisningar)                                                                        | Exakt jämförelse, ingen mönstermatchning                                                                                                                                                                                                                | A                                                                                   |
| Läsa svaret från en annan sajt                                                                                                                                | Inga CORS-huvuden någonsin; preflight (OPTIONS) får 405                                                                                                                                                                                                 | A, E                                                                                |
| Andra metoder, metodbyte via huvud, konstiga adresser (`/`, `//`, `%6b`, `../`)                                                                               | Bara `POST` på exakt konfigurerade adresser                                                                                                                                                                                                             | A                                                                                   |
| Extra mottagare via huvudrader (CRLF, LF, CR, NEL, U+2028, nolltecken)                                                                                        | Enradsfält med kontrolltecken avvisas; ämnet är fast; bara en strikt kontrollerad adress blir svarsadress                                                                                                                                               | A, F (inga farliga tecken i något skickat mejl)                                     |
| E-post med kodade ord, citat, kommentarer, visningsnamn, flera adresser, IP, källrouting                                                                      | Strikt adresskontroll, striktare än standarden                                                                                                                                                                                                          | A, B, Fä, F (resultatet är alltid en enda säker adress)                             |
| Domän med trasig eller falsk punycode (`xn--a`, `xn--abc` som blir kontrolltecken, versaler, `a＠`, `a。b`)                                                   | Varje `xn--`-etikett avkodas (RFC 3492) och måste vara exakt den punycode som URL-parsern ger för tecknen. URL-parsern i workerd och Node 26 kontrollerar inte detta själv                                                                              | A, B, Fä, W                                                                         |
| Fel mottagare i inställningarna                                                                                                                               | Ogiltig `MAIL_TO`/`MAIL_FROM` stänger skarpt läge (503); bindningen låses dessutom i Cloudflare                                                                                                                                                         | A, H                                                                                |
| Dold eller vilseledande text (riktningstecken, nollbredd, mjukt bindestreck, utfyllnadstecken, tagg- och variantväljartecken för dolda instruktioner till AI) | Alla kontroll-, format-, osynliga, privata och otilldelade tecken enligt Unicodes kategorier avvisas i enradsfält och tas bort ur flerradsfält. U+FE0F bara där den syns (❤️, ©️, 1️⃣). Internationella domäner visas som punycode                       | A, B, Fä, F                                                                         |
| Okända fält, `__proto__`, `constructor`, versaler, dubbletter, filer                                                                                          | Bara konfigurerade fält, en gång var, bara text                                                                                                                                                                                                         | A, F (slumpade fältnamn), H                                                         |
| Trasiga eller enorma kroppar, falsk `Content-Length`, tusentals fält, ogiltig UTF-8                                                                           | Storleksgräns (även utan `Content-Length`), kroppen läses först efter hastighetsgränsen, parsningsfel ger 400                                                                                                                                           | A, B, F (slumpade byte)                                                             |
| Kringgå hastighetsgränsen (`X-Forwarded-For` m.fl., byta formulär)                                                                                            | Bara Cloudflares `CF-Connecting-IP`; saknas den stängs formuläret (503). En gemensam räknare för alla formulär och en för alla besökare                                                                                                                 | A, B, H, W                                                                          |
| Fejkade eller återanvända Turnstile-biljetter                                                                                                                 | Cloudflare kontrollerar; svaret måste ha `success: true`, rätt värdnamn, formulärets åtgärd och vara högst 5 minuter gammalt; samma idempotensnyckel vid nytt försök                                                                                    | A, B (exakta tidsgränser), F (slumpade svar), H, W, E                               |
| Cloudflare svarar inte eller konstigt                                                                                                                         | Ett nytt försök, sedan skickas inget (503)                                                                                                                                                                                                              | A, B, H                                                                             |
| Testnycklar i produktion                                                                                                                                      | Godtas bara i torrläge                                                                                                                                                                                                                                  | A, H                                                                                |
| Bottar                                                                                                                                                        | Fällan (`_gotcha`) ger samma svar som ett lyckat inskick men skickar inget                                                                                                                                                                              | A, H                                                                                |
| Läckor via svar eller loggar                                                                                                                                  | Svaren ekar aldrig indata; loggar har bara händelse, formulär, fältnamn ur konfigurationen, rensade felkoder och `cf-ray` om det ser ut som ett ray-id; oväntade fel loggar bara feltypen, och bara om den är ett vanligt namn (högst 64 bokstäver A–Z) | A, B, C, H                                                                          |
| Ogiltiga gränser i en tårtbeställning (exponent, hex, breda siffror, datum som inte finns, för tidigt/sent)                                                   | Strikta typer per fält, datum räknade i sajtens tidszon                                                                                                                                                                                                 | A, B, F, H                                                                          |
| Fel konfiguration av en sajt                                                                                                                                  | Kontrolleras vid start; bara `FormConfigError`, aldrig ett annat fel                                                                                                                                                                                    | B, C, F (slumpade konfigurationer)                                                  |
| Långsamma reguljära uttryck (ReDoS)                                                                                                                           | Inga nästlade upprepningar; längder kontrolleras först                                                                                                                                                                                                  | B, Semgrep                                                                          |

## Så vet vi att testerna räcker

- **Täckning:** varje rad och funktion i `src/` körs av något test. Gränserna står i
  `vitest.config.ts` och stoppar CI.
- **Mutationstester (Stryker):** koden ändras på drygt 1 100 små sätt och testerna ska upptäcka
  ändringen. 92 % upptäcks; under 90 % stoppar den nattliga körningen. De som överlever är
  nästan alla extra skyddslager som en senare kontroll också fångar (t.ex. längd- och
  teckenkontrollen före e-postkontrollen) och texter i loggar.
- **Slumptester (fast-check):** 1 000 försök per egenskap i varje CI-körning, 20 000 varje natt.

## Pipeline

| Kontroll                                     | Var                                      | Vad                                                                           |
| -------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| Format, lint, typer, tester, täckning, bygge | `ci.yml` (`verify`)                      | varje PR och main                                                             |
| E2e i Chromium                               | `ci.yml` (`e2e`)                         | varje PR och main                                                             |
| `npm audit` och `npm audit signatures`       | `ci.yml` (`dependencies`), `publish.yml` | kända sårbarheter och att paketen är äkta                                     |
| Semgrep (öppna regler, låst version)         | `security.yml`                           | kodanalys för JavaScript/TypeScript, hemligheter, Unicode-trick, arbetsflöden |
| Gitleaks                                     | `security.yml`                           | hemligheter i hela git-historiken                                             |
| OSV-Scanner                                  | `security.yml`                           | sårbara beroenden enligt Googles databas                                      |
| zizmor och actionlint                        | `security.yml`                           | säkerhets- och logikfel i arbetsflödena                                       |
| Mutationstester och djupa slumptester        | `nightly.yml`                            | varje natt                                                                    |
| Dependabot                                   | `dependabot.yml`                         | veckovisa uppdateringar av paket och actions                                  |

Säkerhetsanalysen körs också varje måndag, så att nya sårbarheter i oförändrad kod upptäcks.
Alla actions är låsta till en commit (SHA), alla verktygsavbildningar till sin kontrollsumma (digest), och varje jobb har bara de behörigheter det behöver.

Verktygsavbildningarna i `security.yml` (Semgrep, Gitleaks, OSV-Scanner, zizmor, actionlint)
är låsta till sin kontrollsumma och uppdateras inte av Dependabot. Första måndagen varje månad,
och direkt när ett av verktygen får en säkerhetsfix, uppdateras de för hand i en egen PR: ny
version i kommentaren och ny kontrollsumma (`docker buildx imagetools inspect <avbildning>:<version>`).

GitHubs egen kodanalys (CodeQL, `security-extended`, även arbetsflödena) och beroendegranskning
står i `codeql.yml`. De är gratis för publika repon och körs när repot är publikt; i ett privat
repo hoppas de över (jobbet frågar GitHub om repots synlighet), och Semgrep och OSV-Scanner
fyller samma roll.

Paketet publiceras med staged publishing och trusted publishing (`publish.yml`, miljön `npm`
som bara versionstaggar når). Arbetsflödet kan bara lägga en version i kö (`npm stage publish`);
den blir synlig först när ägaren godkänner den på npmjs.com med tvåstegsverifiering. Ingen nyckel
finns: npm godtar bara det arbetsflödet i den miljön, och Trusted Publisher på npmjs.com tillåter
bara `npm stage publish`, inte `npm publish` eller `npm dist-tag`. Varje version får provenance.
Jobbet som har OIDC-rätten installerar inga beroenden; tester och `npm ci` körs i ett eget jobb
utan den rätten, så att ett elakt beroende inte kan publicera. Publicering med nycklar är
avstängd på npmjs.com (Require two-factor authentication and disallow tokens). Så länge de
inställningarna på npmjs.com står kvar (README, "Inställningarna för publiceringen") kan den som
kommer åt arbetsflödet eller repot bara köa en version, inte släppa den. Kontrollera vid varje
release att Trusted Publisher bara visar `npm stage publish` under Permissions.
