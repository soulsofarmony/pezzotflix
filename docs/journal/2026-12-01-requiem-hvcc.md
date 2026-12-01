# 2026-12-01 — Requiem in Firefox, transcode 4K rinviato e poi ripreso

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

## Prossimi passi

1. Il proprietario monta altri 16 GB di RAM nel fisso. Dopo: alzare il limite di WSL in `.wslconfig` (oggi 3 GB) e aggiornare la sezione Environment di `CLAUDE.md` (oggi «8 GB RAM»).
2. Transcode 4K su GPU: ADR (riapre P2), passata del `design-reviewer`, poi l'implementazione. Il motore di decisione e lo Stream Delivery sono percorsi critici: revisione approfondita.
3. Aperto, minore: la lettura dei Tracks per il controllo dei parameter set non ha timeout (stessa esposizione di `indexFor`). L'indice di traccia Matroska è considerato uguale all'indice ffprobe, la stessa ipotesi di `keyframe-index`.
