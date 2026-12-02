# 2026-12-02 — Blow-Up: blocco a 1:42, file interlacciato male

## Cosa è successo

- **Sera del 2026-12-02, Blow-Up (1966) dal TV, Direct Play:** tutto bene fino a circa 1:42, poi il player si ferma, senza errore.
  - Rientrato nel film, riparte dall'inizio. Mandato avanti fino a lì, si blocca ancora.
  - Dal portatile (Chrome) il film arriva alla fine dopo alcuni tentativi, con blocchi di qualche centinaio di ms.
- **Causa, nel file:** il file è un MKV HEVC 1080p con AC-3 2.0 ita, AAC mono eng e PGS eng.
  - Fra circa 6156 s e 6302 s l'audio italiano è scritto **fino a 146 s dopo** il video dello stesso istante. Misura: posizione nel file contro PTS dei pacchetti, con ffprobe.
  - Il resto del film è normale. Timestamp, Cues e bitstream sono corretti: la decodifica con ffmpeg è pulita.

## Effetti

| Dove | Cosa | Perché |
|---|---|---|
| TV, Direct Play | Blocco infinito, nessun errore | Il buffer di Media3 è limitato a 100 MiB (`BUFFER_BYTES`). Per avere l'audio di 1:42:36 servono circa 117 MB di solo video: il buffer si riempie, il caricamento si ferma e l'audio non arriva mai |
| TV, ripresa | Ripartito dall'inizio | 6156 s su 6701 s è il 91,9%, oltre la soglia "visto" del 90% (D3): film segnato come visto, punto di ripresa cancellato |
| Direct Stream, TV e Chrome | `STREAM_FAILED` al segmento 788/789 | Letto come un solo input, in ordine di file, l'audio (in Chrome convertito in FLAC) arriva al muxer fino a 146 s dopo. Con `delay_moov` il primo frammento dura 121 s; il suo `moof` (66 KB) supera il buffer di scrittura di ffmpeg (32 KiB) e sulla pipe resta con dimensione 0 (`BmffError: box "moof" with size 0`) |
| Transcode | `no_output` | Stessa causa: nessun init entro il timeout |
| Chrome, Direct Stream partito prima della zona | Blocchi brevi | Frammenti di solo video, poi un frammento con oltre 100 s di audio |

Riprodotto dal server vero (sessione Chrome a 1:45, segmento 788 → `500`) e con ffmpeg nel container.

## Correzioni (tutte su `main`, push fatto)

1. **Soglia "visto"** (`acdd9de`):
   - un item risulta visto quando manca al massimo il minore fra il 10% della durata e 5 minuti;
   - un episodio di 22 minuti resta al 90%, un film conta solo negli ultimi 5 minuti;
   - D3 rivista nel [domain model](../architecture/01-domain-model.md).
2. **App TV, watchdog degli stalli** (`e7853de`):
   - buffering con `playWhenReady`, `isLoading` falso per 10 s: `reportPlaybackFailure` con `container` e `PLAYBACK_STALLED_BUFFER_FULL`, quindi dal Direct Play si passa al Direct Stream nello stesso punto;
   - nessun avanzamento per 90 s: `unknown` con `PLAYBACK_STALLED_NO_PROGRESS`;
   - lo `StuckPlayerException` di Media3 finisce negli stessi due casi;
   - righe nuove nella tabella dei guasti di [doc 05 §8.10](../architecture/05-technology-evaluation.md#810-player);
   - revisione fatta dall'orchestratore (client).
3. **Server, audio da un secondo input** (`18ea01f`):
   - Direct Stream e Transcode (software e NVENC) aprono il file due volte con lo stesso seek: video, e immagine da bruciare, dall'input 0; audio dall'input 1. Lo scheduler di ffmpeg li legge allineati per timestamp;
   - solo Matroska, WebM e MP4/MOV;
   - [ADR 0003](../adr/0003-streaming-hls-fmp4-segmenter.md) D4 aggiornata;
   - test d'integrazione nuovo su un MKV generato con l'audio in ritardo di 40 s: senza la correzione falliscono 4 casi su 5, con l'errore di produzione;
   - revisione: un `code-reviewer` (nessun punto bloccante); applicate le sue correzioni minori (controllo di ripartenza più stretto, ADR).
- **Verifica dal vivo** (2026-12-03 00:12, dopo il deploy fatto quando il server era fermo):
  - sessione Chrome a 1:45 su Blow-Up, segmenti 788–793: tutti `200`;
  - audio e video allineati in ogni segmento;
  - il segmento 788 risponde in 2,3 s, perché l'input audio deve leggere fino a dove l'audio è scritto.

## Limiti noti

- **MPEG-TS:** resta con un solo input, perché ffmpeg riallinea lo zero di ogni input TS sui flussi che usa. Un `.ts` interlacciato male non è coperto. Il caso già esistente, TS con un bitmap bruciato dopo un seek, usa due input e può avere uno scarto di decine di ms (commento in `transcode-args.ts`).
- **Audio copiato alle ripartenze:** su un pareggio esatto di timestamp con il confine di un frammento, al punto di ripartenza può mancare o ripetersi un frame (21–32 ms). Era possibile anche prima.
- **Doppia lettura:** il file si legge due volte nel tratto dell'audio. Da misurare su un remux UHD con 3 sessioni e sul NAS.

## In sospeso

- **Proprietario:**
  - rifare il remux di Blow-Up con mkvmerge: ripristina l'interleaving, così va anche in Direct Play;
  - prova del watchdog sul TV vero: serve installare l'APK nuovo, con la chiave di firma dal portatile o con l'autorizzazione ADB del fisso.
- **Tracce delle prove** (la pulizia via API è stata bloccata dai permessi): le sessioni di prova del 2026-12-02 e 03 hanno lasciato
  - due righe di cronologia per Blow-Up e `play_count` 6 invece di 5;
  - un progresso a 1:45:05: Blow-Up compare in "Continua a guardare" e si toglie dal menu.
- **Possibile:** misurare l'interleaving all'analisi e cercare altri file della libreria con lo stesso difetto. Vuol dire leggere tutti i file, quindi è lungo.
