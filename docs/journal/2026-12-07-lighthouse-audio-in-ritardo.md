# 2026-12-07 — "The Lighthouse" va in errore: la traccia audio comincia in ritardo

## Cosa è successo

- La sera del 2026-12-07, con il TV sul collegamento Ethernet a 100 Mb/s (`2026-12-07-tv-buffering-tcp.md`), il proprietario ha segnalato che "Requiem for a Dream" regge e "The Lighthouse" va in errore.
- Non è la rete: il film non arrivava a partire. Il registro del Video Service mostra la stessa sessione fallire tre volte di fila.

| Passo | Modalità | Esito |
|---|---|---|
| 1 | Direct Play | il TV rifiuta il file: `DV_PROFILE_UNSUPPORTED:7` (Dolby Vision profilo 7, che questo TV non decodifica; rischio noto) |
| 2 | Direct Stream, video copiato senza Dolby Vision, audio AC-3 italiano copiato | `restart_mismatch`: al segmento 1 il keyframe è a 11011 ms, atteso a 3003 ms |
| 3 | Transcode, audio ancora copiato | `restart_mismatch`: 12012 ms contro 4000 ms |
| 4 | nessuna modalità rimasta | errore sul TV |

## Causa

- Il file: HEVC 2160p con Dolby Vision profilo 7, 92 Mb/s medi; audio AC-3 2.0 inglese (commento), **AC-3 5.1 italiano**, FLAC 5.1 inglese; tre sottotitoli SRT.
- La traccia italiana **non ha pacchetti prima di 10,1 s**; il video e le altre due tracce audio partono da 0. Perché il file sia fatto così non è noto.
- Con l'audio copiato, il muxer MP4 di ffmpeg (`delay_moov`) non scrive niente finché ogni traccia non ha un pacchetto. Il primo frammento esce quindi solo a 10,1 s e contiene tutto il video fino a lì: 264 fotogrammi, da 0 a 11,011 s, al posto di un frammento al secondo.
- Il segmenter taglia i segmenti sui confini fra i frammenti. I primi confini erano dentro quel frammento unico: il primo keyframe che vedeva dopo l'inizio era a 11 s, dove aspettava quello a 3 s, e lo leggeva come un riavvio finito sul keyframe sbagliato, colpa del video.
- La ripianificazione cambiava quindi modalità video (Direct Stream → Transcode) e lasciava l'audio copiato: stesso errore, modalità finite.
- Riprodotto nel container con il file vero:

| Audio | Primo frammento | Frammenti successivi |
|---|---|---|
| AC-3 copiato | 264 fotogrammi video (0–11,011 s), audio da 10,1 s | uno al secondo |
| AC-3 → FLAC | 24 fotogrammi (0–1,001 s), audio da 0 (silenzio) | uno al secondo |

- `ffprobe` dichiara `start_time` 0 anche per la traccia italiana: il ritardo si vede solo leggendo il primo pacchetto.

## Correzione

- Decisione: ADR 0003, Decisione 4, nota "Traccia audio che comincia in ritardo (2026-12-07)".
- Lo Stream Delivery riconosce il caso sul primo frammento di ogni esecuzione: audio copiato, frammento che scavalca un confine di segmento, audio che comincia più di 1 s dopo il primo keyframe. Lo segnala come `audio_starts_late`, un fallimento di formato che esclude la **copia dell'audio**, non la modalità video.
- La ripianificazione, che già esisteva, converte la traccia. La conversione riempie di silenzio l'inizio, quindi i frammenti escono regolari.
- Lo start ora aspetta il primo frammento, che ffmpeg scrive insieme all'init. Il fallimento arriva quindi dentro `StartPlayback` e il server ripianifica prima di rispondere: il client non vede errori.
- Percorso atteso per "The Lighthouse" sul TV: Direct Play rifiutato dal TV (Dolby Vision 7) → Direct Stream con audio copiato, fallito e ripianificato dentro il server → Direct Stream con l'audio italiano convertito (in FLAC, se il TV lo dichiara; altrimenti il formato successivo della scala). Due tentativi automatici su tre.
- Il film si vede in HDR10: il Dolby Vision profilo 7 su questo TV non ha una strada.

## Revisione del codice

Due passaggi del `code-reviewer` (Stream Delivery è un modulo critico), con prove sue su ffmpeg vero. Correzioni applicate:

| Passaggio | Rilievo | Correzione |
|---|---|---|
| 1 | Una traccia in ritardo di oltre circa 2700 fotogrammi (110 s a 25 fps) non veniva riconosciuta: il `moof` supera i 32 KiB e ffmpeg lo lascia con dimensione 0 | Un `moof` senza dimensione come primo frammento, con l'audio copiato, è lo stesso fallimento |
| 1 | Falso positivo su file sani con GOP più corti di un blocco audio: dopo un seek l'audio copiato comincia fino a un blocco dopo il keyframe | L'audio è "in ritardo" solo oltre 1 s dal primo keyframe; sotto, resta il riavvio da un keyframe prima |
| 1 | Lo start rispondeva prima del controllo: lo stream nasceva già fallito e serviva il giro del client | Lo start aspetta il primo frammento |
| 2 | Il `moof` senza dimensione non veniva riconosciuto quando arrivava nella stessa lettura dell'init (1 start su 36 sotto carico) | Si giudica dal piano, non dall'init letto |
| 2 | Con la soglia di 1 s, una traccia che comincia vicino al punto di partenza, con GOP corti, finiva in `restart_mismatch` terminale | Al tentativo automatico la soglia è 0 |
| 2 | Init non scritto su disco (errore di scrittura): il tentativo successivo dava uno start riuscito senza init | L'init si registra solo dopo la scrittura |

Lasciati come limiti (ADR 0003): l'esclusione vale per codec, non per traccia; il tentativo perso si ripete a ogni sessione; un ritardo che ffmpeg impiega più di 20 s a leggere non viene riconosciuto.

## Verifica

- Test: unità su segmenter e `HlsStream`; `delivery-audio-late.integration.test.ts` con ffmpeg vero su tre file generati (audio da 10,1 s, audio da 70 s a 50 fps, GOP di 280 ms con audio regolare). La suite completa passa, tranne tre test che non c'entrano: i due noti sulla durata dei campioni di questo PC e un timeout di `db-backup` sotto carico, che da solo passa.
- Sul server di casa, con il file vero, dopo il deploy (sessioni di prova dall'API, modalità forzata):

| Film | Prova | Esito |
|---|---|---|
| The Lighthouse | Direct Stream da 0 | start in 0,6 s; ripianificato con l'audio in FLAC; segmenti 0–4 serviti, video e audio da 0, un frammento al secondo |
| The Lighthouse | Direct Stream da 50 min | audio AC-3 copiato, segmenti serviti |
| The Lighthouse | Transcode su GPU da 5 s | ripianificato con l'audio in FLAC, segmenti serviti |
| Requiem for a Dream | Direct Stream da 0 e da 30 min | audio copiato, segmenti serviti |
| Requiem for a Dream | Transcode su GPU da 10 min | segmenti serviti |

- Non provato: il film sul TV. Lì conta anche la banda: 92 Mb/s medi su un collegamento che ne porta circa 94, più qualche Mb/s per l'audio in FLAC al posto dell'AC-3.

## Effetti delle prove

- Chiudere una sessione di prova scrive come punto di ripresa la posizione di partenza. Le prove hanno spostato il punto di ripresa di "Requiem for a Dream" (era a 83,9 s) e la percentuale di "The Lighthouse" (0,2 %): rimessi com'erano con una sessione di ripristino. Nella cronologia del profilo restano le sessioni di prova.
- Una `DELETE` della sessione con `Content-Type: application/json` e senza corpo risponde 400 e lascia la sessione aperta, che occupa l'unico posto di riproduzione: va mandata senza quell'intestazione.

## In sospeso

- **Proprietario:** riprovare "The Lighthouse" sul TV.
- Leggere il primo pacchetto di ogni traccia audio all'analisi, per pianificare subito la conversione della sola traccia in ritardo (ADR 0003, alternative).
