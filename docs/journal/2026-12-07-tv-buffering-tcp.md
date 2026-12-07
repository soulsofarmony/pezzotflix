# 2026-12-07 — TV: buffering continuo su un 4K, una sola connessione TCP non basta

## Cosa è successo

- **Sera del 2026-12-06, "C'era una volta il West" (1968), 2160p, 33 GB, dal TV:** il film si ferma di continuo a bufferizzare.
  - TV sul Wi‑Fi a 5 GHz, server (PC fisso) in cavo sul modem.
  - Lo stesso film su iPad non si ferma a lungo, ma ogni tanto perde qualche fotogramma.
- **Sessione:** Direct Stream (video copiato, audio DTS‑HD MA 2.0 ita → FLAC). Il tratto visto, 560–720 s, chiede 21–28 Mb/s; il film intero 16–28.
- **Il TV riceveva 11–12 Mb/s.** L'app aspettava dati: thread di caricamento al 2% di CPU, memoria libera, underrun dell'audio ogni 15–25 s.

## Causa

Il percorso verso il TV ha due salti radio: modem → ripetitore TP‑Link (stesso canale 52 a 5 GHz) → TV. Su questo percorso si perde circa l'1% dei segmenti TCP, e **una sola connessione TCP** non regge la portata del film. La capacità radio invece c'è.

| Misura sul TV (2026-12-07, 5 GHz) | Risultato |
|---|---|
| UDP dal server a 100 Mb/s | arriva tutto, stabile secondo per secondo; tetto circa 150 Mb/s |
| 1 connessione TCP | 17–27 Mb/s medi, con secondi vicino a zero; a tratti 50–60, a tratti 8 |
| 2 connessioni TCP | 53 Mb/s |
| 4 connessioni TCP | 52–64 Mb/s |
| 8 connessioni TCP | 63–68 Mb/s, mai sotto 24 |
| Segmenti ritrasmessi dal server (contatori di Windows) | 0,9–1,4% |
| Ping al ripetitore durante un download lento, pacchetti da 60 KB | 9 ms: la tratta modem → ripetitore è libera |
| Ping al TV durante lo stesso download | 100 ms medi, punte di 400–2000: la coda si forma sull'ultimo salto |

- Il mittente TCP verso il TV è **Windows**, non il container: il proxy delle porte di Docker Desktop chiude la connessione sull'host. Algoritmo di congestione: CUBIC, che a ogni perdita taglia la velocità.
- Lo stato del collegamento cambia da solo nel giro di minuti: le prove A/B vanno alternate più volte, una misura sola inganna.

## Cosa non era

Tutto misurato sul TV via ADB, a coppie alternate.

| Sospetto | Esito |
|---|---|
| Server, ffmpeg, file | No: ffmpeg a 22–36× il tempo reale, audio e video allineati entro 0,15 s in ogni frammento, scheda di rete a 1 Gb/s senza errori |
| Direct Stream invece di Direct Play | No: il Direct Play avrebbe chiesto di più (27 Mb/s, otto tracce audio) |
| Banda a 2,4 GHz al posto dei 5 GHz | No: circa 19 Mb/s sul SSID "tv" creato dal proprietario |
| Risparmio energetico del Wi‑Fi del TV | No: un `WifiLock` porta il ping a riposo da 40 a 5 ms, ma la portata non cambia (24 contro 22 Mb/s su otto giri) |
| Bluetooth sullo stesso chip (scansione BLE continua di sistema) | Poco: 34 Mb/s spento contro 26 acceso |
| Decodifica 4K che disturba la ricezione | No: con un 4K locale in riproduzione la portata è la stessa |
| Richieste 802.11k del ripetitore (il TV fa una scansione) | No: 0,2 s l'una, una decina in tre minuti |
| NordVPN sul server | No |

Tre ipotesi dette al proprietario durante la sessione sono risultate sbagliate: il canale condiviso fra ripetitore e modem come causa unica, i 2,4 GHz come rimedio, il `WifiLock` come rimedio. La modifica con `setWakeMode` è stata tolta.

## Correzione

- **App TV: caricamento su più connessioni** (`ParallelRangeDataSource`, modulo `:player`).
  - Vale per il file in Direct Play e per i segmenti HLS: sei richieste `Range` da 2 MiB in parallelo, al più 12 MiB in memoria.
  - Playlist, init, sottotitoli, trickplay e immagini restano su una richiesta sola.
  - Il server non cambia: file e segmenti rispondono già a `Range` (`sendFile`).
- Decisione registrata in [doc 05 §8.10](../architecture/05-technology-evaluation.md#810-player).
- Costruita da un `module-implementer`, rivista dall'orchestratore (client). Test: 136 verdi, di cui 16 nuovi su `ParallelRangeDataSource`; lint senza errori.

## Verifica sul TV

Build di debug installata accanto all'app del proprietario (`dev.pezzotflix.tv.diag`), stesso film, giri alternati.

| Giro | Build | Primi 100 MiB | Connessioni verso il server |
|---|---|---|---|
| 1 | prima | 23 s (collegamento in fase buona) | non contate |
| 2 | con la correzione | 24 s | 6 |
| 3 | prima | 45 s, con 28 s a 4–10 Mb/s | 2 |
| 4 | con la correzione | 23 s | 7 |
| 5 | prima | 33 s | 2 |
| 6 | con la correzione, 5 minuti | 18 s, punte a 135 Mb/s | non contate |

- **Giro di 5 minuti** sul tratto pesante (da 7 a 13 minuti di film): a buffer pieno lo scarico segue il consumo, circa 27 Mb/s; nessun underrun dell'audio, nessuno stallo nei log.
- **Direct Play** ("2001: Odissea nello spazio"): modalità `direct_play`, 6 connessioni, 66 s di film in 60 s di misura, nessun errore.
- La build release con R8 compila, ma **non è stata provata sul TV**.

## Limiti noti

- **Seek dell'estrattore:** in Direct Play un MKV con i Cues in fondo fa due aperture brevi all'avvio. Ognuna lancia fino a cinque richieste che vengono annullate subito, e le loro connessioni si chiudono. Rimedio possibile: partire con le richieste parallele solo dopo i primi byte letti.
- **Ordine di consegna:** se la connessione del primo pezzo si ferma, gli altri cinque aspettano, fino al timeout di lettura di 30 s. Lo assorbe il buffer da 100 MiB.
- **HTTP/2:** con TLS e h2 tutte le richieste finirebbero su una connessione sola, e il guadagno sparirebbe. Oggi il traffico è HTTP/1.1 in chiaro.
- **Log del server:** un film da 20 GB diventa circa 9.500 richieste. Il volume dei log del Video Service è da controllare.

## Effetti delle prove

- "C'era una volta il West": il punto di ripresa del profilo è ora a 13:15 circa. Era a 13:39 prima delle prove, e a un certo punto risultava azzerato.
- "2001: Odissea nello spazio": ora ha un punto di ripresa a 1:06, prima non ne aveva.
- TV riavviato una volta; Bluetooth spento e riacceso tre volte, per 30 s l'una.
- Il TV è tornato sul SSID a 5 GHz "Dimora Veneta"; il SSID "tv" a 2,4 GHz non serve.

## In sospeso

- **Proprietario:**
  - **decidere come mettere la correzione nell'app vera.** Sul TV c'è ancora la 0.2.0 del 2026-11-07, firmata con la chiave di release che sta sul portatile: senza questa correzione e senza il watchdog del 2026-12-02. Due strade: firmare e installare dal portatile, oppure autorizzare Claude a disinstallarla e a installare dal fisso una build release firmata con la chiave di debug (si perdono solo indirizzo del server e profilo; al prossimo aggiornamento con la chiave di release servirà un'altra disinstallazione). Nel frattempo la correzione è nell'app di prova `dev.pezzotflix.tv.diag`, una seconda icona "Pezzotflix" sul TV: è una build di debug, più lenta nei menu;
  - facoltativo, sul PC server, da PowerShell come amministratore: provare BBR2 al posto di CUBIC (`netsh int tcp set supplemental template=internet congestionprovider=bbr2`, e lo stesso per `datacenter`). Aiuterebbe anche iPad e browser. Si torna indietro con `congestionprovider=cubic`;
  - cancellare la cartella `E:\pzf-b`, rimasta da una build di prova;
  - un cavo fra ripetitore e TV (il TV ha una porta Ethernet), se il ripetitore ha una porta LAN, toglierebbe un salto radio.
- **Sul NAS (Linux):** impostare BBR sull'host (`net.ipv4.tcp_congestion_control=bbr`), così la correzione vale per ogni client.
- **Client web e iPad:** una connessione sola per segmento. I fotogrammi persi su iPad non sono stati indagati.
- **CLAUDE.md** dice Android TV 11; il TV oggi riporta Android 14 (SDK 34).
