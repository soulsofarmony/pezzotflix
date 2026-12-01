# H10 addendum (2026-12-01): GPU 4K → 1080p SDR transcode measurements

Throwaway harness. `run.mjs` runs one ffmpeg command inside a GPU container, writes the fMP4 to
`/tmp/out/<name>.mp4` and prints the wall time, the speed (content seconds / wall seconds) and the time to
the first `moov`/`moof`.

```sh
docker run -d --name hwtest --gpus all -e NVIDIA_DRIVER_CAPABILITIES=compute,video,utility \
  -v "E:/Libreria Pezzottoflix:/media:ro" --entrypoint sleep pezzotflix/video:dev infinity
docker exec hwtest mkdir -p /tmp/out /tmp/work
docker cp run.mjs hwtest:/tmp/work/run.mjs
docker exec hwtest node /tmp/work/run.mjs h10_ref '{"mode":"gpu","src":"/media/Film/<file>.mkv","v":0,"a":4,"ss":0,"dur":48,"kfFrom":0,"tonemap":true}'
docker exec hwtest node /tmp/work/run.mjs h10_rs  '{"mode":"gpu","src":"/media/Film/<file>.mkv","v":0,"a":4,"ss":20,"dur":28,"kfFrom":20,"tonemap":true}'
```

The restart comparison reads both outputs with `ffprobe -show_entries packet=pts_time,flags,size` and compares
the video packets between 24 and 44 s (output time minus the 10 s offset). Results are in
`docs/spikes/S3-stream-latency.md`, section "H10 — Addendum". The audio in this harness is a plain AAC
encode, not the service's anchored audio arguments, so its PTS at the seam is not representative.
