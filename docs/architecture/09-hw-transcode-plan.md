# 09 — Piano del transcode con accelerazione hardware (F5)

- **Stato:** approvato da Claude il 2026-12-01, insieme all'[ADR 0010](../adr/0010-transcode-accelerazione-hardware.md), dopo il passaggio del `design-reviewer`.
- **Richiesta:** proprietario, 2026-12-01: «parti con la transcodifica su GPU», poi «vai in autonomia, mi consegni alla fine il lavoro».
- **Base:**
  - ADR 0010 (D1–D8);
  - [ADR 0003](../adr/0003-streaming-hls-fmp4-segmenter.md) D3, D4, D7;
  - [doc 04](04-playback-architecture.md) P2, P4, §4.2, §8;
  - le misure dell'addendum H10 in [S3](../spikes/S3-stream-latency.md);
  - il codice attuale: `services/video/src/modules/delivery/transcode-args.ts`, `.../playback/decision/engine.ts`, `.../playback/sessions.ts`, `.../delivery/stderr.ts`.

## 1. Obiettivo

Un client che non può ricevere la copia di un film 4K riceve una transcodifica 1080p SDR H.264 fatta dalla GPU. Il caso tipico è un browser senza HEVC 10 bit o senza HDR, che oggi fallisce con «Nessuna modalità di riproduzione possibile».

Su un host `TRANSCODE_HWACCEL=none` (il default) e sulle sorgenti fino a 1080p non cambia niente.

## 2. Processo

- **Una slice di codice, H1,** affidata a un agente `module-implementer` nel suo worktree.
- **Revisione approfondita,** perché si tocca il motore di decisione e lo Stream Delivery:
  1. due `code-reviewer` in parallelo, uno sul motore e sulle sessioni, uno su Delivery, comandi, probe e deploy;
  2. verifica avversaria dei punti trovati.
- **Prova finale sul server vero,** fatta dall'orchestratore (Docker e GPU un agente alla volta).

## 3. Slice H1

1. **Contratto** (prima del codice, ADR 0004): `ServerInfo.features.hardwareTranscode` con `backend` (`none` | `nvenc`), `state` (`off` | `probing` | `ready` | `failed`) e `reason` (stringa o null). È additivo. Poi si rigenerano i tipi (`npm run contract:types`).
2. **Configurazione:** `TRANSCODE_HWACCEL` (`none` | `nvenc`, default `none`) in `app/config.ts` e nel README di deploy.
3. **Backend e probe** (Delivery, file nuovo, per esempio `hw-transcode.ts`):
   - **Probe come ADR 0010 D1:** `hevc_nvenc` Main 10 PQ di 1 s in un file dello scratch, poi `-hwaccel cuda` → `scale_cuda` → `tonemap_cuda` (opzioni D3) → `h264_nvenc` verso `null`. Timeout di 30 s, processo figlio.
   - **Stato:** `off` per `none`; `probing` durante il probe; `ready` o `failed` con il motivo.
   - **Avvio:** il probe parte nello stesso punto di `initTrickplay` e non blocca l'avvio.
   - **Risonda:** dopo un `failed`, con attesa crescente (1, 5, 15 min, poi ogni 15), per sempre finché resta `failed`. Si ferma allo shutdown.
   - **Lettura:** un metodo sincrono nuovo di `StreamDeliveryPort`, `hardwareTranscode(): HardwareTranscodeStatus`.
4. **Classe stderr `hwaccel`** (`stderr.ts`):
   - **Riconosce:** `cuInit`, `CUDA_ERROR_`, `OpenEncodeSessionEx`, `hwaccel initialisation returned error`, `No decoder surfaces`, `Failed setup for format cuda`, `Device creation failed`, `out of memory` (contesto CUDA o NVENC), `No capable devices found`.
   - **Effetto:** un'esecuzione della catena GPU che fallisce con questa classe mette lo stato a `failed` e fa ripartire i tentativi di probe.
   - Per l'HlsStream resta un errore di stream, con un nuovo tentativo e poi terminale. La ripianificazione vede il backend non disponibile e risponde con un motivo chiaro.
5. **Motore di decisione** (`decision/types.ts`, `engine.ts`):
   - **Vincolo:** `DecisionConstraints.hardwareTranscode: { backend: 'nvenc' } | null`.
   - **`checkTranscode`,** per una sorgente oltre 1080p:
     - senza backend, il blocco `transcode_limited` resta com'è oggi;
     - con il backend, il blocco cade se la sorgente è HEVC o AV1, 4:2:0 a 8 o 10 bit, e SDR, HDR10/HDR10+ o DV con livello base HDR10. Il campionamento si legge da `pixFmt`: `yuv420p` e `yuv420p10le` sono ammessi, null è ammesso, il resto è escluso. L'interlacciamento non si controlla (ADR 0010 D4). Restano escluse DV P5, HLG, 4:2:2/4:4:4 e codec diversi, ciascuna con il suo motivo `transcode_limited`.
     - i blocchi di oggi valgono sempre: disattivato, occupato, niente HLS, niente H.264, esclusione.
   - **Burn-in:** un blocco proprio per le sorgenti oltre 1080p, indipendente dal backend. Il sottotitolo non mostrabile viene tolto con il motivo, come oggi; un piano 4K non ha mai `burned`.
   - **Piano:** `VideoTranscode.pipeline: 'software' | 'nvenc'` (`'nvenc'` solo oltre 1080p con il backend). `PLAN_VERSION` sale; i test e i fixture che lo usano vanno aggiornati.
   - **Scelta della versione (ADR 0010 D2):** fra due versioni che richiedono entrambe un transcode video, la qualità di uscita viene prima, come oggi. Solo a qualità uguale vince la sorgente fino a 1080p (pipeline software): è uno spareggio dopo il confronto di qualità, non prima.
   - **Motivi:**
     - per la GPU: «Transcodifica su GPU (NVENC): 3840×2160 HDR10 → 1920×1080 SDR»;
     - il motivo di DV P5 diventa «Dolby Vision profilo 5 … non convertibile dalla transcodifica», senza «software».
6. **Sessioni** (`playback/sessions.ts`): `constraints()` aggiunge `hardwareTranscode`, preso dalla porta (`state === 'ready'` → `{ backend }`, altrimenti `null`). I posti sono quelli di `MAX_TRANSCODES`.
7. **Comando ffmpeg** (`transcode-args.ts`):
   - Con `plan.video.pipeline === 'nvenc'`, `transcodeArgs` costruisce la catena di ADR 0010 D3 con tutte le opzioni fissate (costanti esportate).
   - Restano uguali a oggi:
     - griglia, file `-/force_key_frames` e `-forced-idr 1`;
     - seek accurato da Bₖ₋₁ e primo segmento scartato;
     - audio, `-copyts`, offset e fMP4.
   - **Niente** `bwdif` né burn-in: un `burn` non null con `nvenc` è un errore di programmazione (eccezione).
   - Il ramo software non cambia byte per byte, ed è verificato dai test esistenti.
   - In `service.ts` il controllo «oltre 1080p → STREAM_FAILED» resta solo per `pipeline === 'software'`.
   - `transcodeBlame`: la catena GPU sospetta il video; con la classe `hwaccel` vale anche il punto 4.
8. **Deploy** (ADR 0010 D7):
   - `deploy/compose.gpu-nvidia.yaml` con la prenotazione `deploy.resources.reservations.devices` (driver `nvidia`, `count: all`, `capabilities: [gpu, compute, video, utility]`), `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility` e `TRANSCODE_HWACCEL=nvenc` nell'`environment` del servizio `video`;
   - nel README, i comandi con `-f deploy/compose.yaml -f deploy/compose.gpu-nvidia.yaml`.
9. **Test:**
   - **Unitari:**
     - argomenti della catena GPU: con e senza tone-mapping, seek, audio, rifiuto del burn;
     - motore: 4K con e senza backend; DV P5, HLG, interlacciato, AV1; burn-in su 4K che diventa «tolto»; transcode occupato; browser senza HEVC; scelta fra versioni 4K e 1080p;
     - sessioni: il vincolo arriva dalla porta e `probing` vale non disponibile;
     - probe: esito positivo, negativo, timeout, risonda dopo `failed`;
     - classe `hwaccel` sugli esempi di stderr;
     - `ServerInfo`.
   - **Integrazione con ffmpeg vero,** saltata con un messaggio se il probe NVENC non è `ready` sull'host. Sorgente sintetica 4K HEVC Main 10 HDR10, generata con `hevc_nvenc` (o libx265) con tag PQ. Attraverso il servizio di Delivery:
     - una ripartenza a metà dà lo stesso init e gli stessi campioni dell'esecuzione dall'inizio (`restartDiff`), **con audio convertito** (gli argomenti audio veri del servizio);
     - i keyframe dei confini arrivano entro `transcodeLateMs` (nella misura circa 84 ms più lo scarto della griglia dei fotogrammi);
     - l'uscita è H.264 High 1080p BT.709, senza `clli`/`mdcv`.
10. **Misura finale** (orchestratore, sul server con `compose.gpu-nvidia.yaml`), da un client simulato senza HEVC, su Requiem e sul Settimo sigillo:
    - piano `transcode` con `pipeline: 'nvenc'` e i motivi giusti;
    - StartPlayback fino all'init: **soglia ≤ 3 s** a caldo (H8); si registra anche la prima partenza a freddo, che deve restare sotto il timeout di avvio di 20 s;
    - salto fino al primo segmento: **soglia ≤ 3 s**;
    - nessun `init_mismatch` dopo i salti;
    - CPU e memoria del container durante la riproduzione;
    - `ServerInfo` con `state: ready`.

## Avanzamento

- **H1, passi 1–9:** fatti in `2856d8c` (2026-12-01). Un `module-implementer`, poi due `code-reviewer` in parallelo (motore e sessioni; Delivery, comandi, probe e deploy): niente di bloccante, dodici correzioni applicate. Le precisazioni sono nelle note di implementazione dell'ADR 0010. Test: suite dell'host verde salvo il noto `db-backup`; nel container con la GPU 125/125, probe pronto in circa 1,3 s, init in 1,0–1,3 s anche dopo una ripartenza a metà GOP, keyframe dei confini in ritardo di 0–24 ms.
- **Passo 10:** vedi il journal del 2026-12-01.

## 4. Fuori da questa slice

- Backend `qsv`/`vaapi` per l'N100, da fare sul NAS (ADR 0010 D8).
- Uscita HEVC Main 10 con HDR conservato.
- Sorgenti fino a 1080p sulla GPU.
- Burn-in sulla GPU (`overlay_cuda`).
- DV P5 e HLG sulla GPU.
- `MAX_TRANSCODES` > 1, da misurare.
