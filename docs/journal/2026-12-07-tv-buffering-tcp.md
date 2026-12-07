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
| UDP dal server a 100 Mb/s | arriva tutto, stabile secondo per secondo; tetto circa 130 Mb/s |
| 1 connessione TCP | 16–25 Mb/s medi, con secondi vicino a zero; a tratti 46–56, a tratti 7 |
| 2 connessioni TCP | 49 Mb/s |
| 4 connessioni TCP | 48–59 Mb/s |
| 8 connessioni TCP | 58–63 Mb/s, mai sotto 22 |
| Segmenti ritrasmessi dal server (contatori di Windows) | 0,9–1,4% |
| Ping al ripetitore durante un download lento, pacchetti da 60 KB | 9 ms: la tratta modem → ripetitore è libera |
| Ping al TV durante lo stesso download | 100 ms medi, punte di 400–2000: la coda si forma sull'ultimo salto |

- **Correzione (sera del 2026-12-07):** lo script di misura sul TV campionava ogni 1,08–1,16 s, non ogni secondo, e le portate venivano calcolate come se fosse un secondo. Tutte le portate per secondo scritte durante la giornata erano quindi gonfiate dell'8–12 %.
  - La tabella qui sopra, quelle del powerline e le righe che le citano sono corrette. Le altre portate di questa pagina ("Cosa non era", "Verifica sul TV") vanno lette più basse di circa l'8 %, e i tempi per i primi 100 MiB più lunghi di altrettanto. I confronti fra una prova e l'altra restano validi.
  - Dalla sera lo script legge l'ora da `/proc/uptime`, al centesimo.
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
- **Build release con R8 (0.3.0), provata sul TV dopo la sostituzione dell'app** (vedi sotto): primo avvio, indirizzo del server, profilo e Home a posto; sullo stesso film 7 connessioni, primi 100 MiB in 17 s, 330 MB in 75 s, nessun underrun dell'audio, nessun errore nei log.
- **Catture dello schermo durante il film:** `screencap` restituisce a volte un fotogramma di rumore colorato sul piano video, intero o in parte.
  - Con la release: 2 catture su 14. Con la build senza la correzione: 1 su 30.
  - Compare anche senza la correzione, quindi non viene dal caricamento in parallelo né da R8. È un difetto della cattura: il proprietario guardava il TV durante le prove e sullo schermo non ha visto difetti.

## Sostituzione dell'app sul TV

Il proprietario ha detto sì alla disinstallazione (il controllo dei permessi l'aveva bloccata senza il suo consenso esplicito) e ha chiesto di togliere le app di prova.

- **Prima:** `dev.pezzotflix.tv` 0.2.0 (versionCode 2) del 2026-11-07, firmata con la chiave di release del portatile. Senza questa correzione e senza il watchdog del 2026-12-02.
- **Adesso:** `dev.pezzotflix.tv` 0.3.0 (versionCode 3), build release con R8 del commit `b313bb9`, firmata con la **chiave di debug del PC fisso**. Indirizzo del server e profilo reinseriti via ADB.
- **Conseguenza:** dal fisso gli aggiornamenti si installano sopra con `adb install -r`. Una build firmata con la chiave di release del portatile chiede prima una disinstallazione. Passi in [clients/tv/README.md](../../clients/tv/README.md).
- **Tolte dal TV:** `dev.pezzotflix.tv.diag` (la build di prova di questa sessione) e `dev.pezzotflix.s5probe` (la sonda dello spike S5, lì dal 2026-11-07).
- **Copia della 0.2.0:** l'APK originale è stato copiato dal TV prima di disinstallarlo; sta solo nella cartella temporanea della sessione e non viene conservato.
- Il TV era fuori dalla rete ed è tornato raggiungibile circa 25 s dopo un pacchetto wake-on-LAN al suo MAC Wi‑Fi. Il proprietario però era davanti al TV: non è chiaro se l'abbia svegliato il pacchetto o lui.

## Limiti noti

- **Seek dell'estrattore:** in Direct Play un MKV con i Cues in fondo fa due aperture brevi all'avvio. Ognuna lancia fino a cinque richieste che vengono annullate subito, e le loro connessioni si chiudono. Rimedio possibile: partire con le richieste parallele solo dopo i primi byte letti.
- **Ordine di consegna:** se la connessione del primo pezzo si ferma, gli altri cinque aspettano, fino al timeout di lettura di 30 s. Lo assorbe il buffer da 100 MiB.
- **HTTP/2:** con TLS e h2 tutte le richieste finirebbero su una connessione sola, e il guadagno sparirebbe. Oggi il traffico è HTTP/1.1 in chiaro.
- **Log del server:** un film da 20 GB diventa circa 9.500 richieste. Il volume dei log del Video Service è da controllare.

## Effetti delle prove

- "C'era una volta il West": il punto di ripresa del profilo è a 13:15. Era a 13:39 prima delle prove, e a un certo punto risultava azzerato. Le prove sulla release l'avevano portato a 24:21: è stato rimesso a 13:15 dall'API, con una sessione aperta e chiusa subito.
- "2001: Odissea nello spazio": ora ha un punto di ripresa a 1:06, prima non ne aveva.
- TV riavviato una volta; Bluetooth spento e riacceso tre volte, per 30 s l'una.
- Il TV è tornato sul SSID a 5 GHz "Dimora Veneta"; il SSID "tv" a 2,4 GHz non serve.
- Durante le prove sulla release il film è andato per una decina di minuti con l'audio; alla fine Claude ha messo il TV in standby, mentre il proprietario lo stava guardando. Da non rifare: il TV si lascia acceso com'è.

## Prova con un powerline (sera del 2026-12-07)

Il proprietario ha provato i film più pesanti con la 0.3.0 sul Wi‑Fi: bene fino a 36 Mb/s medi ("La classe operaia va in paradiso"), buffering a intervalli sopra i 50 GB. Poi ha collegato il TV in Ethernet a un adattatore powerline e ha chiesto una misura di banda.

- **Collegamento:** il TV prende `192.168.1.33` su `eth0`; il Wi‑Fi resta senza indirizzo.

| Misura sul TV, via powerline | Risultato |
|---|---|
| 1 connessione TCP (due giri) | 55 e 53 Mb/s medi, minimo 46 |
| 4, 6, 8 connessioni TCP | 56, 54, 56 Mb/s medi, minimo 50 |
| UDP inviato a 70, 90, 120 Mb/s | ne arrivano circa 60 |
| Ping a riposo, e sotto carico | 5 ms, 31 ms medi |

- **Dopo il cambio del cavo Ethernet** (stessa sera): invariato, 53–54 Mb/s in TCP con 1, 4 e 8 connessioni, circa 60 in UDP. Il limite è la tratta sulla rete elettrica, non il cavo.
- **Lettura:** il powerline ha un tetto di circa 60 Mb/s (53–56 in TCP), uguale con una connessione o con otto, e lo tiene senza buchi. Il Wi‑Fi a due salti ha un tetto più alto (circa 130 in UDP), ma in TCP dà 48–63 Mb/s irregolari.
- **Portata media dei film** (ffprobe sui file della libreria):

| Film | Mb/s medi | Con il powerline | Con la nuova configurazione |
|---|---|---|---|
| C'era una volta il West | 27 | sì | sì |
| La classe operaia va in paradiso, La cosa | 36 | sì | sì |
| Arancia meccanica | 55 | al limite | sì |
| Apocalypse Now (Final Cut) | 60 | no | sì |
| Mulholland Drive | 76 | no | sì |
| Requiem for a Dream, Il settimo sigillo | 80–81 | no | sì, con poco margine |
| The Lighthouse | 92 | no | al limite |

- **Nuova configurazione del proprietario** (stessa sera, sempre su `eth0`; cosa sia cambiato non è annotato):

| Misura sul TV, ora da `/proc/uptime` | Risultato |
|---|---|
| 1 connessione TCP | 98,7 Mb/s medi, minimo 97,8 |
| 6 connessioni TCP | 98,7 Mb/s medi, minimo 97,6 |
| UDP inviato a 80 e a 95 Mb/s | arriva tutto |
| UDP inviato a 130 Mb/s | ne arrivano 99 |
| Ping a riposo | 4 ms |

  - Il tetto ora è un **collegamento Ethernet a 100 Mb/s** nel percorso: la portata è piatta e uguale in TCP e in UDP. Con ogni probabilità è la porta di rete del TV, ma la sua velocità non si legge senza root; potrebbe essere anche la porta di un adattatore, uno switch o un cavo a due coppie. Tolte le intestazioni restano circa 94 Mb/s di film.
  - "The Lighthouse" chiede 92 Mb/s medi: le scene sopra la media svuotano il buffer da 100 MiB. Non provato con il film.
- Il TV ha nel kernel i driver per gli adattatori USB–Ethernet gigabit (`CONFIG_USB_RTL8152`, `CONFIG_USB_NET_AX88179_178A`); nessuno è stato provato. Sono la strada per superare i 100 Mb/s, se il limite è la porta del TV.

## In sospeso

- **Proprietario:**
  - facoltativo, sul PC server, da PowerShell come amministratore: provare BBR2 al posto di CUBIC (`netsh int tcp set supplemental template=internet congestionprovider=bbr2`, e lo stesso per `datacenter`). Aiuterebbe anche iPad e browser. Si torna indietro con `congestionprovider=cubic`;
  - cancellare la cartella `E:\pzf-b`, rimasta da una build di prova;
  - un cavo fra ripetitore e TV (il TV ha una porta Ethernet), se il ripetitore ha una porta LAN, toglierebbe un salto radio.
- **Sul NAS (Linux):** impostare BBR sull'host (`net.ipv4.tcp_congestion_control=bbr`), così la correzione vale per ogni client.
- **Client web e iPad:** una connessione sola per segmento. I fotogrammi persi su iPad non sono stati indagati.
- **Anteprime sulla barra (trickplay) sul TV vero:** la 0.3.0 le contiene, ma nessuno le ha ancora guardate lì.
