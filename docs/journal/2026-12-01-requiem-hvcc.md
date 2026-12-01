# 2026-12-01 — Requiem in Firefox e transcode 4K su GPU

## Cosa è successo

- **Requiem for a Dream (2000), remux UHD DV P7 a doppia traccia, in Firefox 161 su Windows:** «Nessuna modalità di riproduzione possibile».
  - Causa: il `CodecPrivate` HEVC dell'MKV è solo l'intestazione `hvcC` da 23 byte, senza VPS/SPS/PPS, che stanno solo nel flusso. Il muxer mp4 di ffmpeg scriveva un `hvcC` vuoto e il parser BMFF lo rifiutava («hvcC too short»). Il log non riportava il messaggio.
  - Correzione in `7118d1a`:
    - lo Stream diretto di questi file passa da `hevc_mp4toannexb`, che fa ricostruire l'`hvcC` dal primo keyframe di ogni esecuzione;
    - i SEI vengono tolti dall'`hvcC` dell'init, perché cambiano da un keyframe all'altro e senza questo ogni ripartenza darebbe `init_mismatch`;
    - il motivo del fallimento finisce nel log (`detail`).
  - Revisione: un `code-reviewer`, che ha trovato il problema delle ripartenze, poi una seconda verifica.
  - Test: unitari, più un test d'integrazione con x265 HRD e `CodecPrivate` tagliato.
  - Verifica: dal vivo sul server e dal proprietario in Firefox: funziona.
- **Il settimo sigillo da un altro PC:** il browser di quel PC non decodifica HEVC Main 10. È un limite del client (estensione HEVC di Windows o GPU troppo vecchia), non un bug.
- **Transcode 4K con accelerazione hardware:**
  - prima annotato come rinviato al NAS futuro (tipo UGREEN DXP2800, Intel N100), commit `c04acdb`;
  - poi il proprietario ha chiesto di farlo subito.
  - Decisione: backend di accelerazione configurabile: `nvenc` ora sul fisso (RTX 3060 Ti, H10 ✅), `qsv` più avanti sul NAS. Il motore di decisione, le sessioni e la consegna restano in comune.

## Transcode 4K su GPU (pomeriggio)

- **RAM:** il fisso ora ha 24 GB. Limite di WSL alzato a 12 GB in `.wslconfig` (commit `51c1c1f`).
- **Decisione:** [ADR 0010](../adr/0010-transcode-accelerazione-hardware.md), accettata dopo due passaggi del `design-reviewer` (`349634d`). Misure nell'addendum H10 di [S3](../spikes/S3-stream-latency.md): catena GPU 6,7–7,7× il tempo reale, ripartenze deterministiche.
- **Codice:** slice H1 del [piano 09](../architecture/09-hw-transcode-plan.md), in `2856d8c`. Un `module-implementer` in un worktree, due `code-reviewer` in parallelo, dodici correzioni, nessun punto bloccante. Documenti in `5a53c97`.
- **In produzione:** il server ora si avvia con l'override della GPU:
  `docker compose -f deploy/compose.yaml -f deploy/compose.gpu-nvidia.yaml --env-file .env up -d --build`.
  Il probe all'avvio dà `hardwareTranscode: { backend: nvenc, state: ready }` in `GET /video/api/v1/server`.
- **Misura finale** (piano 09 passo 10), dal server vero, con un client simulato senza HEVC e senza HDR (Firefox senza estensione HEVC, il caso dell'altro PC):

| | Requiem for a Dream (DV P7, HDR10) | Il settimo sigillo (DV P7, base HDR10) |
|---|---|---|
| Piano | `transcode`, GPU, 1920×1080 SDR H.264 + FLAC | uguale |
| StartPlayback → init | 1,9 s (prima transcodifica dopo l'avvio) | 1,3 s |
| Salto → primo segmento | 2,0 / 2,2 / 2,4 s | 1,9 / 2,0 / 2,2 s |
| Segmento successivo (4 s di video) | circa 0,45 s | circa 0,41 s |
| Init identico dopo i salti | sì (3 su 3) | sì (3 su 3) |

  Soglie del piano rispettate (≤ 3 s). Durante la transcodifica: CPU del container circa 1,1 core, 0,6 GB di RAM, encoder NVENC al 91–97 %, decoder al 72–74 %, 2,2 GB di memoria video. Nessun errore nei log.
- I motivi mostrati al client sono in italiano, per esempio «Transcodifica su GPU (NVENC): 3840×2160 HDR10 (livello base Dolby Vision) → 1920×1080 SDR».

## Prossimi passi

1. **Proprietario:** provare dal PC senza HEVC Il settimo sigillo, e guardare la resa del tone-mapping (la curva della GPU è `bt2390`, quella software `hable`).
2. **Proprietario:** riavviando il server, usare sempre i due `-f` (sopra). Senza l'override il 4K torna solo in Direct Play e Direct Stream.
3. Sul NAS: backend `qsv`/`vaapi` e `compose.gpu-intel.yaml`, da misurare lì (ADR 0010 D8).
4. Aperto, minore: la lettura dei Tracks per il controllo dei parameter set non ha timeout (stessa esposizione di `indexFor`). L'indice di traccia Matroska è considerato uguale all'indice ffprobe, la stessa ipotesi di `keyframe-index`.
5. Aperto: più transcodifiche insieme sulla GPU (`MAX_TRANSCODES` > 1), da misurare.
