# 2026-12-12 — Web client: passata grafica in stile Netflix

## Richiesta

Il proprietario (2026-12-11, sera): la webapp funziona ma in alcuni punti è "pezzotta"; tenere il look and feel Netflix e portarla al passo successivo, in autonomia.

## Cosa è cambiato nel web client

Nessuna dipendenza nuova, nessun cambio di contratto: CSS Modules, token e qualche componente.

| Area | Prima | Ora |
|---|---|---|
| Base | palette bluastra, dimensioni fisse in px | palette neutra (#141414), rosso #e50914; la dimensione del testo cresce con la finestra, così su un monitor 2560×1440 l'interfaccia non resta minuscola |
| Home | solo righe, con la barra di scorrimento del browser sotto ogni riga | un film o una serie "in primo piano" in alto (sfondo, logo del titolo, trama, Riproduci / Altre info), scelto fra gli ultimi 10 aggiunti e diverso ogni giorno; righe a carosello con frecce, numero di card per riga in base alla larghezza |
| Card | poster con titolo sotto | le card larghe ("Continua a guardare") mostrano il logo del titolo sullo sfondo; ingrandimento e anello al passaggio e col focus da tastiera |
| Scheda | poster, testo e bottoni in colonna | sfondo a tutta larghezza con il logo del titolo, bottoni tondi per "La mia lista" e "Visto" con etichetta al passaggio, regia/cast/generi in una colonna a parte, tracce audio e sottotitoli come etichette, miniature per stagioni ed episodi |
| Intestazione | barra piena | trasparente sopra lo sfondo, piena dopo lo scorrimento; icone per ricerca e amministrazione, avatar del profilo |
| Sfoglia e ricerca | filtri sparsi | titolo e filtri su una riga; campo di ricerca grande con icona |
| Profili | riquadri piccoli | pagina centrata "Chi guarda?", riquadri grandi, modalità "Gestisci profili" |
| Player | barra e cursori del browser | barra di avanzamento e volume disegnati (riprodotto, bufferizzato, capitoli), bottoni più grandi; la logica del player non è stata toccata |

Difetti corretti lungo la strada:

- le card di una riga non erano allineate al titolo della riga;
- la pagina aveva una barra di scorrimento orizzontale;
- l'icona della ricerca era disegnata male;
- i ruoli dei crediti (`director`, `creator`, `actor`) e alcuni tipi di job dell'ingest comparivano in inglese;
- un film visto per meno dello 0,5 % mostrava una barra di avanzamento vuota;
- un logo scuro su sfondo scuro era illeggibile (per esempio "Forrest Gump"): ora il client misura la luminosità del logo e, se è scuro, lo disegna in bianco.

## Sfondi senza scritte (server)

- Con il logo del titolo sopra lo sfondo, alcuni film mostravano il titolo due volte (*8½*, *C'era una volta il West*): il server sceglieva per primo lo sfondo TMDB in italiano, che ha il titolo disegnato sopra.
- Decisione: ADR 0007, punto 3, revisione 2026-12-12. Per i backdrop l'ordine delle lingue diventa `null → it → en`; poster e logo restano `it → null → en`.
- Le immagini già scaricate si rinnovano da sole: l'ordine ha una versione (`TMDB_IMAGE_POLICY`) e al primo avvio con una versione diversa le opere con dati TMDB vengono arricchite di nuovo, una volta. Senza questo l'ordine nuovo sarebbe arrivato solo al refresh a 90 giorni.
- In lettura il catalogo ordina i backdrop prima per provenienza e poi per lingua: quello di TMDB vince su quello di Wikidata (proprietà P18), che resta come riserva; 33 titoli ne hanno uno.

## Verifiche

### Review

Un passaggio di `code-reviewer` sulle due modifiche, prima dei commit.

- **Difetto serio, corretto.** La versione dell'ordine delle immagini veniva scritta all'avvio, prima che i job fossero in coda: un server fermato subito dopo l'avvio, o partito senza token TMDB (o con il token rifiutato), avrebbe perso la nuova selezione. Ora la versione viene scritta solo alla fine di una passata di refresh con TMDB attivo; tre test coprono i tre casi.
- **Difetti minori del client, corretti:**
  - le frecce di una riga non si aggiornavano quando cambiava il numero di card;
  - "Vedi tutti" era invisibile su touch;
  - il testo delle etichette dei bottoni tondi finiva nel nome accessibile, e l'etichetta del primo bottone usciva dallo schermo;
  - l'anteprima sulla barra di avanzamento era spostata rispetto al cursore;
  - i titoli lunghi senza spazi uscivano dalla pagina;
  - un logo che non si carica lascia ora il titolo in testo;
  - l'elenco delle tracce veniva letto senza pause dallo screen reader.
- **Lasciati come sono** (cosmetici): le frecce di riga si sovrappongono alle card in finestre molto strette; due clic rapidi sulla freccia possono fermare la riga a metà card.

### Test

- Web client: 37 file, 613 test verdi; `lint`, `typecheck` e `build` puliti (rifatti dopo l'ultima correzione).
- Video Service: i 6 file di test di metadata e catalogo, 166 test verdi; `lint` e `typecheck` puliti. La suite completa, girata prima delle correzioni di review: 2047 verdi e 3 rossi già noti su questo PC (`identify.integration` e `library-ingest.integration` per i sample diversi dal portatile, un test di tempi di `delivery-ebml` che da solo passa).
- axe, sul server di sviluppo: nessuna violazione su home, scheda, sfoglia, ricerca, profili e amministrazione.
- **Non eseguiti:** i test Playwright (`clients/web/test/e2e`), che vogliono uno stack di prova separato e non devono girare contro il server di casa. Ho solo confrontato a mano i selettori che usano con la nuova interfaccia: titoli, nomi dei bottoni, `data-phase` e gli altri attributi del player sono gli stessi.

### Deploy sul server di casa (2026-12-12, 06:08)

Fatto dopo la fine della riproduzione in corso (*Forrest Gump*, flusso scaduto alle 05:59).

- Al primo avvio: `metadata refresh queued: 82`, 82 opere arricchite di nuovo in 25 secondi, nessun errore. Nel database la versione dell'ordine è `2`.
- Backdrop TMDB: 82, tutti senza lingua, cioè senza scritte; 40 sono stati sostituiti.
- Nel browser, su `http://localhost:8080`: home, *8½* e *C'era una volta il West* mostrano il titolo una volta sola; nessuna immagine rotta.
- Player, prova di 15 secondi su *Amici miei – Atto IIIº* (profilo Saimon): Stream diretto, anteprima sulla barra allineata al cursore. Sessione chiusa e avanzamento cancellato: lo stato del film è quello di prima.
- axe sul player ha trovato un solo punto, di gravità media: il contenuto non stava in un landmark, perché il player non ha il `Layout` intorno. C'era già prima del restyling. Corretto (`7a059a6`: la superficie del player è ora `<main>`) e pubblicato alle 06:14 riavviando solo il gateway. Dopo la correzione axe non è stato rifatto sul player, per non aprire un'altra sessione sul profilo del proprietario: la copre un test di unità.
- All'avvio il Video Service scrive un avviso, `ContentTypeParser for 'application/problem+json' not found`: viene da `fastify-openapi-glue` e non dipende da queste modifiche.

Commit: `721ab47` (server), `ee01f1a` (web client), `7a059a6` (landmark del player).

## Cosa resta

- **Lo sguardo del proprietario.** Il giudizio sul risultato è suo: colori, dimensioni, il film "in primo piano". Ogni punto si cambia facilmente.
- **Telefono e touch.** I layout stretti sono stati guardati solo in una finestra ridotta sul PC, mai su un telefono vero.
- **Test Playwright.** Non sono stati eseguiti per questa modifica: vanno fatti girare su uno stack di prova.
- **TV.** Il client TV non è stato toccato: ha la sua interfaccia. Usa però gli stessi backdrop, ora senza scritte: da guardare alla prossima accensione.
- **Sfondi di riserva.** I titoli senza dati TMDB continuano a usare l'immagine di Wikidata, che può avere scritte.
- **Ruolo "sceneggiatura".** Il contratto non ha il ruolo `writer` nei crediti: se arriverà, serve la sua voce nel catalogo dei messaggi.
