# 0010 — Transcode con accelerazione hardware per le sorgenti oltre 1080p

- **Stato:** Accepted (2026-12-01, Claude, su delega del proprietario, dopo due passaggi di `design-reviewer` e le sue correzioni)
- **Data:** 2026-12-01
- **Requisiti collegati:** requisiti §5.2 (transcode quando il client non supporta codec o risoluzione), §5.1 (Direct Play preferito, transcode come fallback), §18 (qualità, portabilità); [doc 04](../architecture/04-playback-architecture.md) P2 (che questa ADR riapre), P4, P5, §4.2, §4.4, §7, §8; [ADR 0003](0003-streaming-hls-fmp4-segmenter.md) D3, D4, D7, D13; [ADR 0006](0006-deploy-e-gateway.md) punto 7 (override Compose per la GPU); spike [S3](../spikes/S3-stream-latency.md) H9, H10 e addendum del 2026-12-01

## Contesto

Con P2 (rivista il 2026-11-04 dopo S3) l'MVP transcodifica in software solo le sorgenti fino a 1080p. Le sorgenti 4K vanno solo in Direct Play o Direct Stream: se servirebbe una transcodifica, la sessione fallisce con un motivo chiaro. È una deviazione temporanea dai requisiti §5.2. È stata accettata perché il transcode 4K software non regge il tempo reale (S3, H9 ❌) e perché H10 non era ancora verificata.

Il 2026-12-01 il caso si è presentato davvero: «Il settimo sigillo» (4K HEVC Main 10, DV profilo 7) non si apre da un PC il cui browser non decodifica HEVC 10 bit. Messaggio: «Nessuna modalità di riproduzione possibile».

Lo stesso giorno, prima, il transcode hardware era stato rinviato al NAS futuro (commit `c04acdb`). Poi il proprietario ha chiesto di farlo subito ([journal](../journal/2026-12-01-requiem-hvcc.md)).

Il server definitivo sarà un NAS tipo UGREEN DXP2800 (Intel N100, Quick Sync). Il server attuale è il PC fisso:
- Ryzen 5 3600X, 24 GB di RAM, WSL limitato a 12 GB;
- RTX 3060 Ti con driver 610.88, Docker Desktop su WSL2.

La soluzione deve funzionare oggi con NVIDIA e domani con Intel, cambiando solo il backend.

Vincoli:
- minima trasformazione necessaria;
- griglia dei segmenti fissa, e riavvii con init identico e con gli stessi fotogrammi e PTS (ADR 0003 D3, D4);
- elaborazione in processi figli;
- un errore di playback ripianifica dalla dimensione sospetta (doc 04 §8);
- una sola immagine del Video Service (jellyfin-ffmpeg), anche su host senza GPU.

## Opzioni considerate

### A. Lasciare P2 com'è (niente 4K in transcode)
- Pro: nessun lavoro, nessun rischio sul motore di decisione.
- Contro: i client senza HEVC 10 bit o senza HDR restano senza strada per tutta la libreria 4K, cioè la maggior parte. La deviazione dai requisiti §5.2 diventa permanente.

### B. Transcode 4K software, piena risoluzione (libx264 dopo zscale/tonemap a 4K)
- Contro: S3 M4 lo misura a 14 fps per il tone-mapping in `gbrpf32le` a 4K, sotto il tempo reale (H9 ❌).

### B'. Transcode software con la riduzione a 1080p prima del tone-mapping
Variante di B suggerita da doc 04 P2: decodifica CPU, `scale` a 1080p, tone-mapping, libx264 veryfast. È stata misurata il 2026-12-01 (addendum S3).
- Pro: niente hardware dedicato.
- Contro:
  - **1,13× il tempo reale** sul Ryzen 3600X (30 s di 2001 in 26,5 s), con **6,7 s** al primo segmento. Non lascia margine per una seconda sessione né per i remux pesanti.
  - Sull'N100 andrebbe peggio.
- Scartata come percorso principale e come ripiego automatico (D6).

### C. Solo NVIDIA, cablato
- Pro: il più rapido da scrivere oggi.
- Contro: sul NAS Intel va riscritto.

### D. Backend di accelerazione configurabile, oggi `nvenc` (scelta)
Una pipeline hardware scelta da configurazione (`TRANSCODE_HWACCEL=none|nvenc`, in futuro `qsv`/`vaapi`), per le sorgenti oltre 1080p. Motore di decisione, sessioni, griglia e consegna restano comuni.
- Pro:
  - copre §5.2 anche per il 4K;
  - per l'N100 servono solo il comando, il probe, il file Compose e una misura;
  - un host `none` resta com'è.
- Contro:
  - una dipendenza dall'hardware e dall'abbinamento driver/ffmpeg, che va sondata;
  - più casi nel motore di decisione, che è un percorso critico.

### E. Delegare il transcode a un prodotto esterno (es. Jellyfin come worker)
- Contro: un secondo server multimediale da tenere allineato (libreria, sessioni, posizioni), contro i requisiti di client proprietari e controllo end-to-end. Scartata.

## Evidenze

- **S3 / H10, 2026-11-04** ([S3](../spikes/S3-stream-latency.md)):
  - dentro Docker Desktop su WSL2 funzionano CUDA decode, `scale_cuda`, `tonemap_cuda` (solo jellyfin-ffmpeg) e NVENC, con ffmpeg 8.x;
  - Vulkan/libplacebo e OpenCL non sono esposti;
  - l'abbinamento ffmpeg/driver va sondato.
- **Addendum S3 del 2026-12-01** (comandi completi e numeri in [S3](../spikes/S3-stream-latency.md), § "H10 — Addendum"). Banco:
  - container dell'immagine `pezzotflix/video` (jellyfin-ffmpeg 8.1.3), driver 610.88;
  - `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`;
  - pipeline con le opzioni di D3, `apply_dovi=0`, `tonemap_mode=itp` e `tradeoff=0`.

| Sorgente | Velocità | Primo segmento |
|---|---|---|
| 2001 (HEVC Main 10 HDR10, re-encode da 21 GB) | 7,7× | 1,4 s |
| Requiem (remux HEVC HDR10 + DV P7 FEL, ~100 Mb/s) | 6,8× | 1,4 s |
| Dune (DV P8.1) | 7,7× | 1,1 s |
| Interstellar (**AV1** Main 10 HDR10) | 7,2× | 1,3 s |
| 8½ (4K **SDR** 10 bit, senza tone-mapping) | 6,9× | 1,2 s |
| B' software su 2001 (Ryzen 3600X) | 1,13× | 6,7 s |

  La velocità è il tempo di film diviso per il tempo d'orologio, dentro un container già avviato. «Primo segmento» è il tempo fino al primo frammento: init e frammento escono insieme (`delay_moov`), e conta anche il pre-roll del segmento scartato.

- **Ripartenze** (il requisito del software, ADR 0003 D4), su 2001 e su Requiem. Confronto fra un'esecuzione da 0 e una ripartenza da B₅ = 20 s, che scarta il segmento 20–24 s, sui segmenti da 24 a 44 s:
  - **init identico** (SHA-256);
  - **479 fotogrammi su 479 con gli stessi PTS**;
  - keyframe agli stessi istanti, 24,108 / 28,112 / … s. Il ritardo di 108 ms è entro `transcodeLateMs` (250 ms).
  - Una prima misura sullo stesso Requiem (600 s contro 616 s, `apply_dovi` di default) aveva già dato init e PTS uguali.
- **Uscita:**
  - H.264 High livello 4.1, 1920×1080, yuv420p, BT.709;
  - nell'init nessun box `clli`, `mdcv` o `dvcC`;
  - picco per segmento di 10,2 Mb/s, media 7,3–9,0 Mb/s, con tetto 12 Mb/s (VBV di 2 s).
- **Default pericolosi di `tonemap_cuda`** (letti con `ffmpeg -h filter=tonemap_cuda`):
  - `apply_dovi` vale `true`: applica il reshaping Dolby Vision quando trova l'RPU;
  - `tonemap_mode` e `tradeoff` valgono `auto`, cioè «dipende dalla GPU».

  Tutti e tre vanno fissati (D3). La primissima misura su Requiem girava con `apply_dovi` di default: era il percorso DV, non quello HDR10 del livello base.
- **Backend futuro Intel:** l'immagine contiene `tonemap_vaapi` e `tonemap_opencl`, ma su Linux nativo con GPU Intel servono anche il driver media e, per OpenCL, `intel-opencl-icd`. **Da verificare** sul NAS: potrebbe servire aggiungere pacchetti all'immagine.

## Decisione

**Opzione D.** Dettagli:

1. **D1 — Configurazione, probe e stato.**
   - **Configurazione:** `TRANSCODE_HWACCEL` vale `none` (default) o `nvenc`.
   - **Chi sonda:** il probe appartiene a Stream Delivery, che possiede i processi media e, con C1, starà nel `video-worker` insieme alla GPU. Parte all'avvio del modulo.
   - **Cosa sonda:** la catena completa, decodifica NVDEC compresa:
     1. codifica `hevc_nvenc` Main 10 di una clip sintetica di 1 s, marcata PQ/BT.2020, in un file temporaneo dello scratch;
     2. decodifica `-hwaccel cuda` di quella clip;
     3. `scale_cuda`, poi `tonemap_cuda` con le opzioni di D3;
     4. `h264_nvenc` verso `null`.

     Timeout duro di 30 s.
   - **Stato esposto dalla porta di Delivery:** `HardwareTranscodeStatus { backend: 'none' | 'nvenc', state: 'off' | 'probing' | 'ready' | 'failed', reason: string | null }`.
   - **Disponibilità:** il motore considera disponibile il transcode oltre 1080p solo con `state === 'ready'`. `probing` vale come non disponibile.
   - **Perdita della GPU in esercizio:** un'esecuzione che fallisce con un errore della nuova classe stderr `hwaccel` mette lo stato a `failed`, con il motivo. Esempi di questi errori: `cuInit`, `CUDA_ERROR_*`, `OpenEncodeSessionEx`, «hwaccel initialisation returned error», «No decoder surfaces», `out of memory` di CUDA. Delivery poi risonda con attesa crescente (1, 5, 15 min, poi ogni 15) finché il probe torna `ready`.
2. **D2 — Ambito.**
   - Il backend transcodifica le sorgenti **oltre 1080p**, con uscita a 1080p al massimo.
   - Le sorgenti fino a 1080p restano sulla pipeline software (libx264), che ha deinterlacciamento e burn-in.
   - **Tra due versioni dello stesso item** che richiedono entrambe un transcode video (Domain Model D2), la qualità viene prima, come in P6. La preferenza per la sorgente fino a 1080p, che non occupa la GPU e consente il burn-in, vale solo come spareggio a qualità di uscita uguale (stessi pixel, stesso HDR). Un DVD a 576p non batte mai un 4K convertito a 1080p.
3. **D3 — Pipeline `nvenc`, con tutte le opzioni fissate:**
   - **Ingresso:** `-init_hw_device cuda=cu:0 -filter_hw_device cu -hwaccel cuda -hwaccel_output_format cuda`, poi il seek accurato da Bₖ₋₁ come nel software.
   - **Video:**
     - `scale_cuda=w=<W>:h=<H>`, con `format=p010le` se c'è il tone-mapping, altrimenti `format=nv12`. W×H rispetta le proporzioni, ha lati pari e sta entro 1920×1080.
     - Per le sorgenti HDR10, o DV con livello base HDR10 (P7, P8.1): `tonemap_cuda=tonemap=bt2390:tonemap_mode=itp:tradeoff=0:apply_dovi=0:format=nv12:t=bt709:m=bt709:p=bt709:range=tv`.
     - `apply_dovi=0` mantiene la regola di oggi: un client senza DV riceve il livello base HDR10 (doc 04 §4.2, ADR 0003 D13), qui convertito in SDR.
     - Le sorgenti SDR (anche a 10 bit) passano dal solo `scale_cuda` a `nv12`.
   - **Encoder:** `h264_nvenc -preset p5 -tune hq -profile:v high -level:v <da h264Level> -rc vbr -cq 23 -b:v 0 -maxrate <M> -bufsize <2 s> -bf 3 -b_ref_mode middle -rc-lookahead 0 -spatial_aq 1 -g 250 -multipass disabled`.
   - **Griglia:** `-/force_key_frames` (file della griglia da Bₖ) e `-forced-idr 1`.
   - **Tempi:** `-enc_time_base:v filter` e `-fps_mode:v passthrough`.
   - **Colore:** tag BT.709 quando c'è il tone-mapping.
   - **Audio e mux:** audio, `-copyts`, offset e fMP4 identici al software (ADR 0003).
4. **D4 — Limiti di questa versione, applicati dal motore (non da Delivery):**
   - **Burn-in:** il motore tiene un blocco proprio sul burn-in per le sorgenti oltre 1080p, indipendente dal backend. Un sottotitolo non mostrabile viene tolto con il suo motivo (doc 04 §8, «si prosegue senza la traccia»), come oggi. Non si pianifica un 4K con `burned`.
   - **Formati di ingresso non misurati, esclusi:**
     - DV profilo 5 (livello base IPTPQc2);
     - HLG;
     - codec diversi da HEVC e AV1, e campionamento diverso da 4:2:0 a 8 o 10 bit (le combinazioni misurate). Il campionamento si legge da `pixFmt`; se manca (null) la sorgente è ammessa, e l'eventuale errore della catena GPU fa da rete (D6).
   - **Interlacciamento:** non si controlla. I fatti dei file non hanno l'ordine dei campi, e lo standard UHD Blu-ray è solo progressivo. Un 4K interlacciato marcato male uscirebbe con il pettine sui fotogrammi: è un rischio accettato e dichiarato. Il rimedio previsto è `bwdif_cuda` per fotogramma, come `bwdif` nel software, da misurare prima.

     Questi casi conservano un motivo `transcode_limited` specifico: per esempio «HLG oltre 1080p: non ancora supportato dalla transcodifica GPU».
   - **Uscita sempre H.264 SDR (limite di ambito dichiarato).** Un client che riceve un transcode 4K vede 1080p SDR anche se presenta l'HDR. Il caso tipico, un browser senza HEVC 10 bit, non perde niente. Un client HDR (TV, box 1080p, telefono) che serve un transcode per risoluzione, bitrate o un'esclusione perde l'HDR.

     Il motivo del piano lo dice («→ 1920×1080 SDR»). L'uscita HEVC Main 10 con HDR conservato (`hevc_nvenc`, 120–154 fps in S3) è il seguito previsto.
5. **D5 — Posti di transcodifica.**
   - Il transcode hardware usa gli stessi posti di `MAX_TRANSCODES` (P4, default 1).
   - Il server è anche il desktop del proprietario: sessioni NVENC e memoria video sono condivise con le app dell'host (browser, registrazioni dello schermo, giochi). Il driver consumer limita le sessioni NVENC contemporanee. Con un posto solo il rischio è basso, ma un'app dell'host che le occupa tutte fa fallire il probe o l'esecuzione (classe `hwaccel`, D1).
   - Si alzerà `MAX_TRANSCODES` solo dopo una misura con flussi contemporanei.
6. **D6 — Errori e ripiego.**
   - Un errore di filtro o di encoder della catena GPU, fuori dalla classe `hwaccel`, è un errore di stream del video: un nuovo tentativo, poi terminale (ADR 0003 D7).
   - Un errore `hwaccel` fa anche quello che dice D1, e la ripianificazione vede il backend non disponibile, con il motivo.
   - **Nessun ripiego automatico sul software** per il 4K: B' misura 1,13×, troppo poco per un film intero e per i remux pesanti.
7. **D7 — Deploy** (allinea ADR 0006 punto 7):
   - **File:** `deploy/compose.gpu-nvidia.yaml` è un override che aggiunge:
     - la prenotazione del device NVIDIA (`deploy.resources.reservations.devices`, `capabilities: [gpu, compute, video, utility]`);
     - `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`;
     - `TRANSCODE_HWACCEL=nvenc` nell'`environment` del servizio. Va nel file Compose, non nel `.env`, così la variabile vive insieme alla GPU.
   - **Attivazione,** documentata nel README di deploy: `docker compose -f deploy/compose.yaml -f deploy/compose.gpu-nvidia.yaml --env-file .env …`. Niente `COMPOSE_FILE`: il separatore cambia fra Windows e Linux, e un `-f` esplicito lo ignorerebbe.
   - **Host senza GPU:** usa solo `compose.yaml` e non cambia.
   - **NAS:** avrà `compose.gpu-intel.yaml`, con `/dev/dri` e il `group_add` del gruppo `render` dell'host (il servizio gira come uid 1000).
8. **D8 — Cosa vede il motore, cosa porta il piano.**
   - **Vincolo:** `DecisionConstraints` riceve `hardwareTranscode: { backend: 'nvenc' } | null`. Non è null solo con lo stato `ready`.
   - **Piano:** porta la scelta, `TranscodePlan.video.pipeline: 'software' | 'nvenc'`. Delivery esegue quello che dice il piano e non decide di nuovo. La ripianificazione e l'explain restano riproducibili dal piano.
   - **Versione del piano:** `PLAN_VERSION` sale, perché i piani passano a un futuro `video-worker` come JSON.
   - **Motivi:** restano stringhe libere nel contratto, quindi cambiarli non cambia il contratto. Il motivo del piano nomina il backend e l'uscita: «Transcodifica su GPU (NVENC): 3840×2160 HDR10 → 1920×1080 SDR».
   - **Diagnostica:** `ServerInfo.features` riceve un campo additivo, `hardwareTranscode { backend, state, reason }`, scritto prima nel contratto.
   - **Backend nuovo** (`qsv`, `vaapi`): si aggiunge con comando, probe, file Compose e una misura sul dispositivo, annotati in questa ADR o in una che la sostituisce. Le regole del motore non cambiano.

## Conseguenze

- §5.2 vale anche per il 4K sugli host con un backend `ready`. La deviazione di P2 resta solo per gli host `none`.
- Documenti da aggiornare quando l'ADR è accettata:
  - doc 04: P2, P4, §4.2 (anche la riga DV P5), §4.4, §8, §9, §10 (righe H9 e H10);
  - ADR 0006, punto 7 («Non ancora presenti»);
  - ADR 0003 («Da rivedere»: l'encoder del Transcode);
  - l'indice delle ADR;
  - in `CLAUDE.md`, l'invariante «Playback» e la riga sul NAS.
- Il motore cambia in punti critici: il blocco `transcode_limited`, il nuovo blocco sul burn-in oltre 1080p e la scelta fra versioni. Serve la revisione approfondita.
- Il motivo di DV P5 («la transcodifica software non può convertirlo») va riscritto, perché ora esiste anche la GPU.
- **Due curve di tone-mapping:** il software usa `hable`, la GPU `bt2390`. Lo stesso titolo in 1080p HDR e in 4K HDR può avere un aspetto un po' diverso quando viene transcodificato. Da guardare insieme alla verifica visiva P5 del proprietario.
- **Rischi aperti:**
  - qualità del tone-mapping su contenuti reali;
  - più flussi contemporanei, non misurati;
  - memoria video con remux a bitrate molto alti;
  - aggiornamenti del driver NVIDIA (coperti dal probe e dalla classe `hwaccel`, non evitati).
- **Sul NAS:** misurare `qsv`/`vaapi` sull'N100 (velocità, init e PTS deterministici, tone-mapping, pacchetti mancanti) prima di abilitarlo. Se non regge, il NAS resta `none` e P2 torna a valere lì.

## Note di implementazione (2026-12-01, slice H1)

Precisazioni emerse dalla revisione del codice. Non cambiano le decisioni sopra: le affinano.

- **D1, errori di decodifica del file.** `hwaccel initialisation returned error`, `Failed setup for format cuda` e `No decoder surfaces` in un'esecuzione sono un errore del video di quel file (classe `decode`): escludono il suo Transcode e lasciano il backend `ready`. Solo gli errori del dispositivo (`cuInit`, `CUDA_ERROR_`, `OpenEncodeSessionEx`, `Device creation failed`, `No capable devices found`, gli stati di perdita del dispositivo di NVENC, la memoria esaurita in un contesto CUDA/NVENC/NVDEC) mettono il backend in `failed`. Altrimenti un solo file che NVDEC non sa decodificare spegnerebbe la GPU per tutti, e il probe la riaccenderebbe dopo un minuto. Nel probe le stesse righe restano un fallimento, perché il clip di prova è noto e buono.
- **D1, classificazione per pipeline.** Le classi `hwaccel` e quella degli errori di decodifica NVDEC si cercano solo nelle esecuzioni della catena GPU: un'esecuzione software non può mai segnare la GPU guasta.
- **D3, tag di colore sui frame.** Prima di `scale_cuda`, quando c'è il tone-mapping, `setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc`. `tonemap_cuda` legge il transfer dai frame e rifiuta un VUI senza tag («unsupported input transfer characteristic: unknown», misurato), mentre il software lo prende dai fatti del file. Dopo le esclusioni di D4, un piano GPU con tone-mapping ha sempre una base PQ.
- **D6, motivo della GPU non disponibile.** Il motore riceve anche un campo solo diagnostico (`hardwareUnavailable`, con stato `probing` o `failed` e il motivo). Il vincolo resta quello di D8. Con il backend configurato ma non pronto, il motivo dice «transcodifica su GPU (NVENC) momentaneamente non disponibile (…)», non il testo di P2.
- **D3, tetto di bitrate.** `maxrate` viene da `TRANSCODE_MAX_BITRATE_BPS`, come nel software (20 Mb/s di default, livello H.264 4.1), non dai 12 Mb/s della misura.
