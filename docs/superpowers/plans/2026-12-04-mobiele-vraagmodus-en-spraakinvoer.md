# Implementatieplan voor mobiele vraagmodus en lokale spraakinvoer

> **Voor uitvoerders:** Gebruik `superpowers:executing-plans` voor uitvoering per taak, of `superpowers:subagent-driven-development` als delegatie is gekozen. Gebruik de selectievakjes om de uitvoering bij te houden.

**Doel** Op mobiel toont Brainstormform één vraag tegelijk. Gebruikers kunnen tekst en toelichtingen inspreken zodra de lokale transcriptieketen werkt.

**Architectuur** De mobiele modus hergebruikt de bestaande vraagkaarten, autosave en antwoordcontrole. Bij spraakinvoer stuurt de browser de opname naar de sessieserver. FFmpeg zet de opname daar om naar mono PCM-audio op 16 kHz, waarna whisper.cpp de tekst maakt. Brainstormform toont die tekst als bewerkbaar concept en schrijft pas na bevestiging naar het antwoord. [whisper.cpp](https://github.com/ggml-org/whisper.cpp)

**Techniek en specificatie** Node.js ≥18.17, bestaande browsermodules, MediaRecorder, FFmpeg en één Whisper-backend. Het voorstel in deze conversatie is de functionele specificatie. De twee werkstromen zijn zelfstandig te testen en op te leveren.

## Randvoorwaarden en keuzes

- **Installatie via de agent.** Brainstormform controleert de keten en bewaart de installatiekeuze. Na expliciete toestemming installeert de agent de ontbrekende onderdelen. Formulier openen, opnemen en status opvragen starten uitsluitend lokale controles en verwerking.
- **Whisper op de formuliermachine.** Gebruik `whisper-cli` op CPU met het meertalige `ggml-base.bin` en automatische taalherkenning. whisper.cpp is als CLI beschikbaar voor de beoogde installatieroutes. faster-whisper voegt Python en CTranslate2 toe. De OpenAI-referentie gebruikt Python en PyTorch. Start met installatieroutes voor Arch/Omarchy en macOS met Homebrew. Op andere hosts kan een handmatig ingerichte keten dezelfde controle doorlopen. [Arch-pakket](https://archlinux.org/packages/extra/x86_64/whisper-cpp/) · [Homebrew-formule](https://formulae.brew.sh/formula/whisper.cpp) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [OpenAI Whisper](https://github.com/openai/whisper)
- **HTTPS voor opnemen vanaf de telefoon.** Gebruik voor deze installatie de bestaande Brainstormform-proxy via Tailscale Serve. Houd de sessieserver op loopback met de bestaande hostcontrole en sessiesleutel. Op gewone HTTP op een LAN-adres blijft de mobiele vraagmodus bruikbaar en blijft de microfoon verborgen. [Microfoontoegang en beveiligde contexten](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- **Compatibiliteit en privacy.** Behoud de huidige vraag-, antwoord-, upload- en exportformaten. Voeg geen npm-runtimeafhankelijkheden of buildstap toe. Audio gaat alleen naar de formuliermachine en blijft tijdens verwerking in het geheugen. Bewaar uitsluitend tekst die de gebruiker invoegt, via de bestaande autosave. Er is geen cloudfallback.

## Werkstroom A · Mobiele vraagmodus

### Taak 1 · Navigatie en antwoordcontrole per vraag

**Bestanden** `src/ui.js`, `src/ui.html`, `src/i18n.mjs`. Gebruik de bestaande `buildPages`, zichtbaarheidsregels, validatie en review. Houd de desktopweergave en haar paginering intact.

- [x] **Leg de regressies vast.** Bouw een testformulier met twee categorieën, een voorwaardelijke verplichte vraag, een notitie, een upload, een lange preview en `autoAdvance: true`. Controleer dat op 390 px steeds één vraag zichtbaar is, dat een keuze nooit zelf naar de volgende vraag springt en dat een verborgen verplichte vraag afronden niet blokkeert.
- [x] **Voeg de mobiele stapweergave toe bij `max-width: 640px`.** Leid de stappen in bestaande volgorde af uit de pagina’s en gebruik het vraag-ID als anker bij SSE-toevoegingen, herladen en wisselen van schermbreedte. Bewaar dat anker naast het bestaande lokale paginanummer. Herstel een oude sessie via het paginanummer als het anker ontbreekt. Als de actieve vraag wegvalt, kies de eerstvolgende zichtbare vraag en anders de vorige. Toon bij nul zichtbare vragen `0 van 0` en laat de gebruiker naar het overzicht.
- [x] **Maak de navigatie compact.** Toon categorie, vraagnummer en voortgang op basis van zichtbare vragen. Zet **Vorige** links en **Volgende** rechts in de bestaande sticky footer. Gebruik op de laatste stap **Antwoorden controleren** en in het overzicht **Afronden**, met **Bewerken** per vraag. Behoud overslaan en delegeren op de kaart. Laat de mobiele knop voor het overslaan van een hele pagina weg. Gebruik dezelfde validatie, met een foutmelding naast de vraag en focus op het ongeldige veld of de vraaggroep.
- [x] **Maak ruimte voor lange inhoud.** Houd titel, label, vraagintro, antwoord en notitie beschikbaar. Klap aanvullende uitleg in onder **Meer uitleg** en open grote inlinepreviews via de bestaande previewdialoog. Laat de vraagkaart normaal scrollen. Houd rekening met de iPhone-safe-area, het mobiele toetsenbord en 44 × 44 px voor navigatieknoppen. Focus na navigatie de vraagkop zonder het toetsenbord te openen. Respecteer `prefers-reduced-motion`.
- [x] **Verifieer en commit de mobiele werkstroom afzonderlijk.** Test de browsercriteria onderaan en voer `npm test` uit. Documenteer het mobiele gedrag en het breakpoint in `docs/live-sessions.md` en `CHANGELOG.md`.

## Werkstroom B · Lokale spraakinvoer

### Taak 2 · Transcriptieketen en sessie-API

**Bestanden** Nieuwe `src/speech.mjs` voor de lokale adapter, bestaande `src/server.mjs` voor de HTTP-routes en nieuwe tests in `test/speech.test.mjs`.

- [x] **Voeg eerst adapter- en HTTP-tests toe.** Test met gesimuleerde processen en korte mediafixtures. Een onleesbaar model, ontbrekende decoder of mislukte inferentie moet `available: false` geven. Test ook afgebroken uploads, foutieve media, overschrijding van de duur en een tweede gelijktijdige aanvraag. Laat de tests vóór implementatie aantoonbaar falen.
- [x] **Implementeer `probeSpeech({ signal } = {})` en `transcribeAudio(bytes, { mimeType, signal })`.** De probe resolveert `ffmpeg` en `whisper-cli` uit het lokale `PATH`, opent het model en doorloopt conversie en inferentie met korte meegeleverde, niet-persoonlijke testaudio. Controleer zowel WebM/Opus als MP4/AAC. Retourneer `available` en een vaste `reason` zoals `runtime_missing`, `converter_missing`, `model_missing` of `probe_failed`. Deel lopende probes binnen het proces. Cache succesvolle probes zolang de gevonden binaries en het model dezelfde bestanden zijn. Een mislukking kan opnieuw worden gecontroleerd.
- [x] **Dwing de limieten op de server af.** Accepteer maximaal 8 MiB en 120 seconden. Laat FFmpeg via stdin decoderen naar 16-bit mono PCM van 16 kHz, met een begrensde uitvoer net boven 120 seconden zodat te lange opnames worden geweigerd. Gebruik alleen de toegestane containerformaten en lokale pipes. Geef PCM met een WAV-header via stdin aan `whisper-cli` en vang tekstuitvoer op. Gebruik vaste argumenten zonder shell, maximaal vier Whisper-threads, één transcriptieverzoek tegelijk per sessieserver en een verwerkingstime-out van 90 seconden. Geef bij digitale stilte of lege Whisper-uitvoer `no_speech` terug. [Whisper CLI](https://github.com/ggml-org/whisper.cpp/tree/master/examples/cli) · [Whisper leest audio van stdin](https://github.com/ggml-org/whisper.cpp/blob/master/examples/common-whisper.cpp)
- [x] **Voeg sessieroutes toe.** `GET /api/speech` retourneert `{ speech: { available, reason } }`. `POST /api/speech/transcribe` accepteert ruwe `audio/webm`- of `audio/mp4`-bytes en retourneert `{ text }` of `{ error: code }`. Beide routes vallen onder `/s/<token>`, de bestaande hostcontrole en `Cache-Control: no-store`. De POST vereist een open sessie. Weiger cross-origin browseraanvragen, ook achter de bestaande proxy. Koppel disconnect, sessiesluiting en time-out aan het stoppen van de subprocessen. Geef het verwerkingsslot pas vrij wanneer de subprocessen zijn afgesloten. Stuur geen paden, procesuitvoer, audio of transcriptietekst naar diagnostische logs.
- [x] **Verifieer en commit de adapter en API.** `node --test test/speech.test.mjs` en `npm test` moeten slagen. Controleer dat een transcriptieverzoek niets schrijft naar uploads, voortgang, antwoorden of exports.

### Taak 3 · Installatiekeuze en agentintegratie

**Bestanden** `src/session.mjs` voor het bestaande configuratiepad, `src/cli.mjs` en `src/mcp.mjs` voor de lokale interface. Werk de gebundelde skill en `docs/install.md`, `docs/cli.md` en `docs/mcp.md` bij.

- [x] **Leg de instellingen en gelijktijdigheid vast in tests.** Twee gelijktijdige agentprocessen krijgen samen maximaal één geldige claim. Een weigering blijft na herstart gelden. Een verlopen of vervangen claim kan geen keuze meer opslaan. Een handmatig werkende keten geeft ook bij `declined` een beschikbare microfoon.
- [x] **Bewaar `installationPreference` machinebreed onder `configRoot()` in `speech.json`.** Gebruik `unset` bij afwezigheid en bewaar `accepted` of `declined` atomair. Houd dit los van `profile.json`, zodat het wissen of vervangen van een profiel de keuze niet terugzet. Gebruik een korte exclusieve bestandslock rond claim en voorkeursschrijfwerk. Een aanbod krijgt een uniek `offerId` en verloopt na tien minuten. Laat verlaten aanbiedingen vrijvallen en valideer de claim opnieuw voordat een keuze wordt verwerkt. Defaults voor v1 zijn `whisper.cpp`, `base` en `auto`.
- [x] **Bied dezelfde handelingen aan via CLI en MCP.** Voeg `brainstormform speech status|claim|accept <offerId>|decline <offerId>|release <offerId>` toe en MCP-tool `speech_settings({ action, offerId? })` met dezelfde acties. Voeg `speech: { available, reason, installationPreference, canOfferInstall }` toe aan de sessie-informatie van `ask` en `ask_questions`. `canOfferInstall` betekent dat een automatisch aanbod in aanmerking komt. De agent toont de vraag pas na een geslaagde `claim`. Een ontbrekend of defect onderdeel na acceptatie krijgt herstelinstructies. Geef in de formulierinstellingen status, hercontrole en een expliciete optie om een geweigerd aanbod opnieuw toe te staan. Die optie zet de voorkeur terug op `unset` en maakt oude claims ongeldig.
- [x] **Leg het installatiepad in de skill vast.** Laat de agent vóór toestemming uitleggen welke pakketten ontbreken, hoeveel de pakketbeheerder verwacht te downloaden en dat het meertalige model circa 142 MiB groot is. Gebruik de officiële pakketten `whisper-cpp` en `ffmpeg` op Arch/Omarchy, of `whisper.cpp` en `ffmpeg` via Homebrew. Na acceptatie downloadt de agent de vastgezette modelversie naar een tijdelijk bestand onder `configRoot()/models/`, controleert SHA-256 `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe` en hernoemt het atomair naar `ggml-base.bin`. Laat de agent vervolgens de lokale keten controleren. Bij weigering verwerkt de agent `decline` direct en loopt de bestaande formulierflow door. [Vastgezette modelversie](https://huggingface.co/ggerganov/whisper.cpp/blob/fb5ed9369c26eaf08392504d8446da431e0fffb9/ggml-base.bin)
- [x] **Verifieer en commit.** `npm test` moet slagen, inclusief CLI- en MCP-controles voor een claimrace, weigering na herstart, handmatige herinschakeling en compatibiliteit met bestaande sessieresponsen.

### Taak 4 · Opname, concept en bevestiging

**Bestanden** Nieuwe `src/speech-ui.js` voor recorder en browserstatus. Koppel deze aan de bestaande veld- en autosave-events in `src/ui.js`. Gebruik `src/ui.html` en `src/i18n.mjs` voor bediening en Nederlands/Engels.

- [x] **Leg de browserflow vast met een test voor een laat antwoord.** Start verwerking, annuleer, navigeer naar een ander veld en laat het oude verzoek alsnog afronden. Het oude antwoord, het nieuwe veld en de autosave mogen daardoor niet veranderen. Test ook dat een gebruiker tijdens verwerking handmatig tekst kan toevoegen en dat **Toevoegen** die recentste tekst behoudt.
- [x] **Toon de microfoon bij geschikte velden.** Vereis een geslaagde serverprobe, een beveiligde browsercontext, `getUserMedia` en een ondersteund MediaRecorder-formaat. Gebruik `MediaRecorder.isTypeSupported()` voor WebM/Opus en MP4/AAC. Toon **Inspreken** bij tekst, lange tekst, een geopende notitie en zichtbaar **Anders, namelijk**. Vraag toestemming bij de eerste klik. Geef concrete hersteltekst bij geweigerde toestemming, ontbrekende microfoon of opnamefout. [MediaRecorder-formaatdetectie](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static)
- [x] **Implementeer één opname tegelijk.** Toon tijdens opname een rode indicator met tekst, timer en een signaal op basis van het echte microfoonniveau. Waarschuw vanaf 110 seconden en stop bij 120 seconden. Toon afzonderlijke meldingen voor lokale beschikbaarheidscontrole en verwerking, met uitleg bij de eerste opname over het laden van het model. Gebruik een rustige `aria-live`-regio, zonder aankondiging per timerseconde. Bij interne navigatie tijdens opname kan de gebruiker blijven, stoppen en verwerken, of annuleren en verdergaan. Opruimen stopt microfoontracks en timers en breekt een lopend verzoek af. Een sessiesluiting of een vraag die door conditionaliteit verdwijnt, ruimt de actieve opname eveneens op.
- [x] **Bevestig tekst op het oorspronkelijke veld.** Houd het concept in browsergeheugen, gekoppeld aan vraag-ID en veldsoort. Toon **Invoegen** bij lege velden en **Toevoegen aan antwoord** bij ingevulde velden. Maak **Vervangen** een afzonderlijke expliciete actie. Lees de huidige veldwaarde opnieuw bij bevestiging en laat **Ongedaan maken** die waarde herstellen zolang de gebruiker de ingevoegde tekst nog niet handmatig heeft gewijzigd. Laat invoegen en ongedaan maken via het bestaande input- en autosavepad lopen. Behandel het concept als gewone tekst, ook als het HTML-tekens bevat.
- [x] **Verifieer en commit.** Voer de browsercriteria uit, draai `npm test` en documenteer toestemmingen, HTTPS, lokale verwerking en herstelgedrag in `docs/live-sessions.md` en `CHANGELOG.md`.

## Eindcontrole en oplevering

- [ ] **Mobiel en desktop.** Test op 320 en 390 px en op desktop. Controleer herladen van een bestaande sessie, draaien van het scherm, live toegevoegde vragen, verborgen verplichte vragen, terugnavigeren, upload, preview, matrix en lange Nederlandse tekst. Controleer op echte iOS Safari en Android Chrome met geopend toetsenbord dat invoer, validatiefout en footer bereikbaar blijven. Test toetsenbordbediening, zichtbare focus, tekstvergroting en verminderde beweging.
- [ ] **Whisper-proef na toestemming.** Verifieer de gedocumenteerde installatie op de omgevingen waarvoor die route wordt gepubliceerd. Test op de doelhardware korte Nederlandse en Engelse opnames, stilte en een opname van twee minuten. Gebruik `base` voor de release als de betekenis van de korte testzinnen behouden blijft, een opname van tien seconden binnen vijftien seconden als concept verschijnt en de opname van twee minuten binnen de serverlimiet klaar is. Als de proef faalt, kan de mobiele modus zelfstandig worden opgeleverd.
- [ ] **Privacy en herstel.** Test een opname vanaf de telefoon via de gecontroleerde HTTPS-Tailscale-link. Verifieer dat de browser de audio alleen naar de formulierhost stuurt, dat er geen audio of onbevestigd concept in sessiebestanden staat en dat annuleren tijdens upload of verwerking het antwoord intact laat. Test dezelfde sessie via onbeveiligd HTTP op een testnetwerk voor de verwachte typmodus zonder microfoon.

**Gecontroleerd voor dit plan** De huidige suite slaagt met 113 tests. FFmpeg op deze machine heeft lokaal gegenereerde WebM/Opus- en MP4/AAC-audio naar 16 kHz PCM omgezet. De Whisper-snelheid en echte mobiele browsers blijven acceptatietests voor uitvoering. Het plan staat in dit antwoord omdat Plan Mode schrijfacties beperkt. Het beoogde bestand bij uitvoering is `docs/superpowers/plans/2026-12-04-mobiele-vraagmodus-en-spraakinvoer.md`.

## Uitgevoerde acceptatieproeven

- Chromium op 320 en 390 px en op desktop. Navigatie, validatie, herladen met en
  zonder opgeslagen vraag-ID, breder en smaller venster, live toevoegingen,
  notitie, upload, matrix, dialoog met Escape en verminderde beweging liepen door.
- Na toestemming is het vastgezette model lokaal geïnstalleerd en de checksum
  gecontroleerd. De ondertekende Arch-pakketten draaiden in de gebruikersmap,
  omdat installatie met Pacman een beheerderswachtwoord vroeg.
- Via HTTPS en Tailscale Serve maakte Chromium met gesimuleerde microfooninvoer
  van tien seconden Nederlands in 2,2 s een concept. Engels in MP4/AAC kwam
  terug in 1,7 s en twee minuten Nederlands in WebM/Opus in 11,7 s. Stilte gaf
  `no_speech`. De browser stuurde de opname naar de formulierhost. De opname
  en het onbevestigde concept verschenen niet in sessiebestanden. HTTP bood
  tekstinvoer en autosave zonder microfoon. Voor de audio gebruikten we een
  fragment uit de opname van [Vlinderdas door Isabelle90 met de stem van Suzanne](https://commons.wikimedia.org/wiki/File:Recording_(6).ogg)
  en het [Engelse Whisper-voorbeeld](https://github.com/ggml-org/whisper.cpp/blob/master/samples/jfk.wav).
- Openstaande apparaatproeven zijn echte iOS Safari en Android Chrome met
  toetsenbord en microfoon, inclusief de AAC-duurlimiet op iOS, en installatie
  via Homebrew op macOS.
