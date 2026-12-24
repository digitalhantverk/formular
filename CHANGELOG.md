# Ändringar

Versionerna följer [semver](https://semver.org/lang/sv/). Från 1.0.0: en ny huvudversion
(1.x → 2.0) kan kräva ändringar i sajternas konfiguration, övriga gör det inte. **Före 1.0.0 kan
varje ny mellanversion (0.1 → 0.2) bryta**; bara 0.1.0 → 0.1.1 är säker. 1.0.0 släpps innan den
första riktiga kundsajten använder paketet.

Varje version har avsnitten **Säkerhet**, **Brytande**, **Nytt** och **Rättat** när de behövs.
En version med ett Säkerhet-avsnitt ska ut till alla sajter inom 7 dagar.

## 0.4.0 (2026-12-24)

Sajternas konfiguration behöver inte ändras. Svar och loggar ändras på ett par ställen, så det
är ändå en ny mellanversion.

### Brytande

- Fel hemlig nyckel för Turnstile (`invalid-input-secret`, `missing-input-secret`) är ett fel hos
  sajten: svaret är 503 `unavailable` i stället för 403 `turnstile`, och händelsen är
  `turnstile-unavailable` i stället för `turnstile-rejected`.
- Loggarna har nivåer: `info` för det som gick bra, `warn` för stopp och `error` för fel hos
  sajten eller Cloudflare. Tidigare var nästan allt `warn`. Händelsernas namn är desamma. Larm
  som bygger på nivån behöver ses över.
- Inskick med fel innehållstyp, för stora eller oläsliga inskick loggas nu (`unsupported`,
  `too-large`, `unreadable`). Tidigare stoppades de utan spår.

### Nytt

- `clientErrorPath` (valfri): sajtens skript kan rapportera fel i besökarens webbläsare med en
  fast felkod, t.ex. när Turnstile inte går att ladda. Bara fasta koder godtas, och de räknas för
  sig i hastighetsgränsen. Se README, "Fel i besökarens webbläsare".
- Ett oväntat fel loggas med platsen i koden (`at`: funktion, rad och kolumn), aldrig med
  felmeddelandet.
- Typerna `LogEvent` och `ClientErrorCode` exporteras.
- README beskriver alla händelser och rekommenderar `redact_query_string: true` i sajtens
  `wrangler.jsonc`, så att det som står efter frågetecknet i adressen inte sparas i loggen.

### Rättat

- `cf-ray` kom aldrig med i loggraderna, eftersom Workern får det utan flygplatskoden.

## 0.3.0 (2026-12-23)

### Brytande

- Paketet kräver Node 26 (`engines: ^26.15.1`), som är LTS sedan oktober 2026. I sajten: byt
  `.nvmrc` och `engines` till Node 26 i samma PR som paketet, eftersom `engine-strict` annars
  stoppar `npm ci`. Cloudflare läser versionen från `.nvmrc`. Koden och konfigurationen är
  oförändrade; Workern körs som förut i Cloudflares körmiljö, som inte beror på Node-versionen.

### Nytt

- Publiceringen kör npm från Node 26 i stället för en separat Node 24, eftersom Node 26 har
  npm 11 som `npm stage publish` kräver.
- `allowScripts` i `package.json` (npm 11, hanteras med `npm install-scripts`):
  installationsskripten för esbuild och workerd körs inte (npm 11 blockerar dem som standard).
  Testerna och bygget fungerar utan dem.

## 0.2.2 (2026-12-23)

### Säkerhet

- E-postadresser med trasig eller falsk punycode i domänen avvisas, t.ex. `anna@xn--a.se` eller
  en `xn--`-etikett som avkodas till kontrolltecken. Kontrollen byggde på att URL-parsern
  avvisar sådana domäner. Det gör Node 22, men inte Cloudflares körmiljö (workerd) eller
  Node 26, så i produktion släpptes de igenom som svarsadress. Risken var låg: domänen kunde
  bara innehålla a–z, 0–9 och bindestreck, så inget kunde hamna i mejlets huvudrader, men svar
  till adressen studsade. Nu avkodas varje `xn--`-etikett och måste vara exakt den punycode som
  domänens tecken ger.
- Testerna kör nu en sådan adress genom exempel-Workern i workerd, så att skillnader mellan
  Node och Cloudflares körmiljö syns.

## 0.2.1 (2026-12-19)

### Nytt

- Varje version läggs i kö på npmjs.com (`npm stage publish`) och blir synlig först när ägaren
  godkänner den med tvåstegsverifiering. Arbetsflödet kan inte längre publicera på egen hand.
  Koden är oförändrad.

## 0.2.0 (2026-12-19)

### Brytande

- Paketet heter nu `@digitalhantverk/formular` och ligger på npmjs.com i stället för GitHub
  Packages, och repot är `digitalhantverk/formular`. I sajtens Worker-mapp: ta bort raderna för
  den gamla namnrymden och `npm.pkg.github.com` ur `.npmrc`, ta bort `NODE_AUTH_TOKEN` och
  `packages: read` ur CI och byggvariabeln `NODE_AUTH_TOKEN` i Cloudflare, byt beroendet
  (avinstallera det gamla paketet och kör
  `npm install @digitalhantverk/formular@0.2.0 --save-exact`, så att låsfilen pekar på
  registry.npmjs.org) och byt importen i Workern till `'@digitalhantverk/formular'`.
  Konfigurationen och API:t är oförändrade.

### Nytt

- Publikt med MIT-licens, publicerat från GitHub Actions med provenance (från nästa version med
  trusted publishing). Ingen nyckel behövs för att installera paketet.
- Varje loggrad har anropets `cf-ray` (om huvudet ser ut som ett ray-id), så att ett inskick
  kan följas från sajtens Pages-funktion till Workern.

### Rättat

- Läcktesterna täcker nu alla utfall som loggas (hastighetsgränser, Turnstile, fällan,
  torrläge, skarpt läge, mejlfel och saknad IP-adress).

## 0.1.0 (2026-12-19)

- Första versionen, flyttad från portfoliosajtens formulär-Worker och gjord konfigurerbar.
  Publicerad privat på GitHub Packages under ett tidigare namn.
- Flera formulär per Worker, var och ett med egen adress, Turnstile-åtgärd och ämnesrad.
- Fälttyper: text, textarea, email (kan bli svarsadress), tel, date, select, number och
  checkbox, alla med strikta gränser.
- Torrläge (`MODE=dry-run`) där allt kontrolleras men inget skickas.
- `FormResponse` (svarets form) och `FIELD_LIMITS` (gränser som inte står i konfigurationen),
  så att sajtens formulär kan använda serverns exakta gränser.
- Koden är uppdelad i domän, användningsfall och adaptrar (se `docs/arkitektur.md`).
- Saknas besökarens IP-adress (`CF-Connecting-IP`) stängs formuläret (503).
- Besökarens flerradstext citeras med `> ` i mejlet, så att den inte kan se ut som mejlets egna
  rader.
- Osynliga tecken stoppas enligt Unicodes kategorier (\p{Cc}, \p{Cf},
  \p{Co}, \p{Cn}, \p{Cs}, \p{Default_Ignorable_Code_Point}) plus tom punktskrift. U+FE0F godtas
  bara där den syns: efter ett tecken som annars visas som text (❤️, ©️) och i sifferrutor
  (1️⃣). Det täcker bl.a. variantväljare, utfyllnadstecken, mjukt bindestreck och taggtecken,
  som kan dölja text, t.ex. instruktioner till en AI som läser mejlet.
