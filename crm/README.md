# Lerumsboxen Leads-CRM

Den som googlar Lerumsboxen hamnar på **konsultation.html** och fyller i sina kontaktuppgifter. Leadet sparas i ett Google Sheet som fungerar som CRM, och ni får ett mejl direkt.

```
Google-sökning → konsultation.html → Apps Script (webbapp) → Google Sheet "Lerumsboxen Leads"
                                                            ├→ mejl till er
                                                            └→ bekräftelsemejl till leadet
```

## Installation (ca 10 min)

1. **Skapa arket.** Öppna sheets.new och döp det till *Lerumsboxen Leads*. Använd ett eget ark, inte medlemsarket.
2. **Lägg in scriptet.** Gå till *Tillägg → Apps Script*, ta bort det som står där och klistra in hela `Leads_AppsScript.gs`.
3. **Ändra KONFIG** överst i filen. Sätt `NOTIFY_EMAILS` till den adress som ska få leads, och flera adresser får separeras med kommatecken.
4. **Kör `setup`.** Välj funktionen i listan och klicka Kör, och godkänn sedan behörigheterna. Det skapar flikarna *Leads* och *Översikt*.
5. **Kör `installTriggers`.** Det ger en daglig påminnelse kl 08 och en månatlig GDPR-rensning.
6. **Driftsätt.** Välj *Driftsätt → Ny driftsättning → Webbapp*, sätt *Kör som: Jag* och *Åtkomst: Alla*, och kopiera URL:en.
7. **Koppla formuläret.** Klistra in URL:en i `LEADS_SCRIPT_URL` i `konsultation.html` och publicera sidan.
8. **Testa.** Skicka in ett test-lead och kontrollera att det dyker upp i arket och att mejlet kommer fram.

> Om ni ändrar scriptet senare väljer ni *Driftsätt → Hantera driftsättningar → Redigera → Ny version*, så behåller ni samma URL.

## CRM-appen (tavla för mobil och dator)

CRM-appen ligger på **https://app.lerumsboxen.com/crm/** (filen `crm/index.html`). Den visar leads som kort i kolumner per status. Allt sparas i arket *Lerumsboxen Leads*.

- **Flytta ett lead:** dra kortet till en annan kolumn. På mobilen håller du fingret på kortet en kort stund och drar det till en flik högst upp. Du kan också trycka på en status i kortet.
- **Öppna kortet:** tryck på ett namn. Där finns kontaktuppgifter och meddelande, knappar för Ring, Inget svar, Svarade och Mejla, samt fälten Ansvarig, Nästa uppföljning och Anteckningar. Fälten sparas automatiskt.
- **Inget svar:** tryck på *Inget svar* efter ett samtal som inte besvaras. Svarar personen inte inom 3 dagar (`NO_ANSWER_DAYS`) får ni ett mejl med ett färdigt SMS och en knapp som öppnar SMS-appen. SMS:et finns också i kortet med knapparna *Kopiera* och *Öppna i SMS*.
- **Bekräftelsemejlet** till nya leads ändrar du i appen under **✉ Utskick**. Där kan du slå av och på mejlet, ändra ämne och text, se en förhandsvisning och skicka ett test till dig själv. Platshållarna `{förnamn}`, `{namn}`, `{intresse}` och `{gym}` ersätts automatiskt. Texten sparas i scriptets *Script Properties*, så du behöver inte driftsätta om när du ändrar den. *Återställ standardtext* hämtar texten i `AUTOREPLY_DEFAULT`.
- **SMS-texten** ändrar du i `SMS_TEMPLATE` i KONFIG. Där ersätts `{förnamn}` och `{gym}` automatiskt.

### Vem kommer in?

Endast **admins** kommer in. Man loggar in med Google, och scriptet kontrollerar varje anrop på servern:

1. Google-inloggningen verifieras hos Google (rätt app, verifierad e-post, inte utgången).
2. E-postadressen måste tillhöra en medlem som har **admin** i kolumnen *admin* i medlemsregistret (fliken *Members* i medlemsappens kalkylark) och som har kopplat sitt Google-konto (kolumnen *email*). Adresser i `CRM_USERS` släpps också in, som reserv.

Alla andra möts av "har inte admin-behörighet", även om de känner till adressen. I medlemsappen syns knappen **Leads** bara för admins, men det är kontrollen på servern som skyddar leads.

- **Ge någon tillgång:** sätt *admin* i medlemsregistret. Medlemmen behöver ha loggat in i medlemsappen med Google en gång, så att e-postadressen finns i registret. Ändringen gäller inom 5 minuter.
- **Ta bort tillgång:** ta bort *admin* i registret (och adressen ur `CRM_USERS` om den står där).
- **Kontrollera:** kör funktionen `visaCrmBehoriga` i Apps Script-editorn. Loggen visar vilka som får logga in just nu.

Personalen behöver inte ha tillgång till arket och får ingen varning om overifierad app.

### Installera appen

1. **Uppdatera scriptet.** Ersätt koden i Apps Script med den nya `Leads_AppsScript.gs`. Behåll dina egna värden i KONFIG. Filen `App` i Apps Script behövs inte längre och kan tas bort.
2. **Koppla medlemsregistret.** Öppna medlemsappens kalkylark och kopiera ID:t ur adressen (delen mellan `/d/` och `/edit`). Klistra in det i `MEMBERS_SPREADSHEET_ID` i KONFIG.
3. **Lägg gärna in dig själv i `CRM_USERS`** som reserv, till exempel `CRM_USERS: 'din.adress@gmail.com'`.
4. **Kör `visaCrmBehoriga` en gång** och godkänn behörigheterna. Scriptet behöver nu läsa medlemsarket och kontakta Google för att verifiera inloggningar. Kontrollera i loggen att rätt admins listas.
5. **Kör `setup` igen** om du inte har gjort det sedan kolumnerna *Samtalsförsök*, *Ej nådd sedan*, *SMS skickat* och *Erfarenhet FF* lades till.
6. **Uppdatera formulärets driftsättning.** Välj *Driftsätt → Hantera driftsättningar → Redigera (pennan) → Version: Ny version*. Appen anropar samma driftsättning som formuläret (*Kör som: Jag*, *Åtkomst: Alla*), så URL:en ändras inte. Den separata driftsättningen för appen ("Användaren som öppnar webbappen") behövs inte längre och kan arkiveras.
7. **Kontrollera Google-inloggningen.** Appen använder samma OAuth-klient som medlemsappen. I Google Cloud Console → *API:er och tjänster → Inloggningsuppgifter* ska klienten ha `https://app.lerumsboxen.com` under *Godkända JavaScript-ursprung*. Medlemsappen loggar redan in där, så det står troligen redan med.
8. **Installera appen.** Öppna **https://app.lerumsboxen.com/crm/** (eller tryck på **Leads** i medlemsappen). I mobilen: Safari → dela-knappen → *Lägg till på hemskärmen*, eller Chrome → menyn → *Installera app*. På datorn: installationsikonen i adressfältet i Chrome eller Edge. Den gamla adressen `/leads/` skickar vidare hit.

`crm/index.html` körs i testläge med påhittade leads när den öppnas lokalt (localhost) eller med `?mock` i adressen. Då sparas ingenting.

## Så få Google-sökare till formuläret

- **Google Företagsprofil** (business.google.com): lägg länken till `konsultation.html` som bokningslänk eller webbplats, och gärna som ett inlägg med knappen *Läs mer*.
- **Hemsidan**: länka eller knappa till sidan, till exempel "Boka gratis konsultation".
- **Spåra källan**: lägg till `?src=google-profil` (eller `utm_source=…`) i länkarna. Då syns det i kolumnen *Källa* och under *Per källa* i Översikt.

## Arbeta i CRM:et

| Kolumn | Användning |
|---|---|
| Status | Rullista: Ny → Kontaktad → Konsultation bokad → Konsultation genomförd → Blev medlem / Ej intresserad / Ingen kontakt |
| Ansvarig | Den som tar leadet |
| Senast kontaktad | Fylls i automatiskt när status lämnar *Ny* |
| Nästa uppföljning | Ett datum. Försenade datum blir röda och kommer med i morgonmejlet |
| Anteckningar | Fritext |

- Raderna färgas efter status, och filtret i rubrikraden går att använda.
- Menyn **Leads** i arket innehåller *Lägg till lead manuellt* (för den som ringer eller kommer in direkt) och *Skicka påminnelse nu*.
- **Översikt** visar antal per status, konvertering, leads de senaste 30 dagarna, samt fördelning per intresse och källa.
- **Morgonmejlet** går bara ut när något behöver göras: leads som väntat mer än 24 h, eller uppföljningar som är idag eller försenade.

## Spam och säkerhet

- Formuläret har ett dolt honeypot-fält och en minsta ifyllnadstid, och samma kontakt kan bara skicka en gång per 10 min.
- Värden som börjar med `= + - @` sparas som text, vilket stoppar formelinjektion.
- Leads ligger i ett eget ark, så appens öppna `pull`-endpoint i `Kod_v4.gs` kan inte läsa dem.

## GDPR

- Formuläret kräver samtycke, och texten säger vad uppgifterna används till.
- `anonymizeOldLeads` körs den 1:a varje månad. Den tömmer namn, telefon, e-post, meddelande och anteckningar på avslutade leads (*Ej intresserad* och *Ingen kontakt*) som är äldre än `RETENTION_MONTHS` (12). Statistiken finns kvar.
- Leads med status *Blev medlem* rensas inte automatiskt.
- Dela arket bara med personal som behöver det.
