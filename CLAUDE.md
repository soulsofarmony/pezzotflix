# CLAUDE.md — Pezzotflix (Home Media Platform)

Self-hosted home media platform for the owner's digitized Blu-ray / UHD Blu-ray collection (MKV files: mostly x265 re-encodes of about 20 GB per 4K film or less, per the owner on 2026-11-07; full remuxes stay supported). Streaming-service UX, original quality, proprietary clients, fully self-hosted. The project is developed mostly by Claude, guided and reviewed by the owner: optimize for correctness, clarity and maintainability.

Source of truth for requirements: `docs/requirements/0001-video-service-requirements-v0.1.md`. Read it before any design or implementation work.

## Current phase

**MVP BUILT → OWNER TRIAL.** The MVP (step 8) is complete; next come the owner's trial with the real library, the pending owner checks and the known gaps in the journal. The home server runs on the owner's desktop PC since 2026-11-12 (library `E:\Libreria Pezzottoflix`, IP 192.168.1.16; outcome and pending steps in `docs/journal/2026-11-07-trasloco-sul-fisso.md` §7). Since 2026-11-05 the owner has **delegated decisions to Claude**: Claude closes the design chain, chooses the stack (ADRs accepted by Claude) and builds the MVP autonomously. The owner reviews results and can request any change. Update this checklist as steps complete.

- [x] 0. Requirements v0.1 — `docs/requirements/`
- [x] 1. Domain model — `docs/architecture/01-domain-model.md`
- [x] 2. Components & responsibilities — `docs/architecture/02-components.md`
- [x] 3. Interfaces — `docs/architecture/03-interfaces.md`
- [x] 4. Playback architecture — `docs/architecture/04-playback-architecture.md`
- [x] 5. Evidence spikes S1–S4 + H10 — `spikes/`, reports in `docs/spikes/` (S1 ✅, S2 ✅, S3 ✅, S4 ✅ incl. TMDB live tests on 2026-11-05, H10 ✅/❌). Pending owner checks: SDR colour check in Chrome/Edge/Firefox (decides P5), 5.1 listening on c1–c7 over HDMI, a DV profile 7 sample (H11)
- [x] 6. Technology evaluation + ADRs — `docs/architecture/05-technology-evaluation.md`, `docs/adr/`: 0001–0007 all Accepted (0007 revised after the TMDB tests; 0003 streaming and 0005 web client accepted on 2026-11-05)
- [x] 7. MVP implementation plan — `docs/architecture/06-mvp-plan.md`
- [x] 8. MVP build — F0 scaffold ✅ (78c6713); F1a ingest: F1a.1 library + analyzer ✅ (2ed688f), F1a.2 identifier + catalog write ✅ (21d61b0), F1a.3 catalog read + admin ✅ (9c96f38), F1a.4 metadata + artwork ✅ (e5c57c1); F1b playback: F1b.0 plan + delivery port ✅ (c15320d), F1b.1 profiles ✅ (c08a5ec), F1b.2 decision engine + sessions ✅ (3e2b8c1), F1b.3 stream delivery ✅ (4c60f78), F1b.4 subtitles + transcode ✅ (5acca04); F1c web client ✅ (8111756); follow-ups ✅ (5da30a8), Italian reasons ✅ (f80caf5); F2 integration: F2a Compose stack + e2e ✅ (5808b1e), final review + fixes ✅ (5d2cc18, ec718e4, a5d698a, 910ad92), final e2e on a fresh stack ✅. **MVP done (2026-11-06).** Resume from `docs/journal/2026-11-05-sessione-portatile.md`.
- [x] 9. TV client (ADR 0008, plan `docs/architecture/07-tv-client-plan.md`): F3a ✅ (739b67f), F3b ✅ (2026-11-07), tested on the Android TV emulator. First run on the real TV on 2026-11-07: the 2001 in Direct Play, with resume and embedded PGS, works; the rest of plan §7 is pending. Build and install: `clients/tv/README.md`; the release signing key is outside the repo, in `%USERPROFILE%\.pezzotflix\` on the laptop. Since 2026-12-07 the player loads the file and the HLS segments over several TCP connections (`docs/journal/2026-12-07-tv-buffering-tcp.md`); since the same day the TV runs 0.3.0 with this fix, a release build signed with the **desktop's debug key** (owner's choice): the desktop updates it with `adb install -r`, while a build signed with the laptop's release key needs an uninstall first (`clients/tv/README.md`).
- [x] 10. Trickplay, seek-bar previews (ADR 0009, plan `docs/architecture/08-trickplay-plan.md`): T1 server ✅ (5a56b9b, d464c4a), T2 web ✅ (bcc832a), T3 TV ✅ (97949e2, emulator only). Live on the desktop server since 2026-11-27. Pending: the check on the real TV (it runs a build with the previews since 2026-12-07, and the desktop's ADB key is authorised there; nobody has looked at the previews yet) and plan §5.2. Journal: `docs/journal/2026-11-27-trickplay.md`.
- [x] 11. Hardware-accelerated 4K transcode (ADR 0010, plan `docs/architecture/09-hw-transcode-plan.md`): H1 ✅ (2856d8c), live on the desktop server with `deploy/compose.gpu-nvidia.yaml` since 2026-12-01. Pending: the `qsv`/`vaapi` backend on the NAS. Journal: `docs/journal/2026-12-01-requiem-hvcc.md`.
- [x] 12. Web client visual pass, Netflix style (no new dependency, no contract change): hero on Home, row carousels, title logos over textless backdrops, redrawn item page, header, profiles and player controls ✅ (ee01f1a, 7a059a6). Server side, backdrops without text come first and stored images are picked again once when the order changes (ADR 0007 point 3, revised 2026-12-12; 721ab47). Live on the desktop server since 2026-12-12. Pending: the owner's own look, a real phone, the Playwright e2e on a test stack (not run for this change). Journal: `docs/journal/2026-12-12-restyling-web.md`.

## Hard rules

- **Technology follows requirements.** No language, framework, DB, protocol or library is chosen for product code without an **Accepted** ADR in `docs/adr/`. Never pick tech "by habit" or convenience. Spikes may use whatever is fastest, because spike code is throwaway.
- **Delegated decisions (owner, 2026-11-05).** Claude decides design and technology and accepts its own ADRs, after a `design-reviewer` pass. Every decision still gets an ADR or a decision row, so the owner can audit and reverse it. Claude may push to `origin/main` at milestones. Owner-only items are listed under Agent workflow.
- **Language.** Documents under `docs/` are written in **Italian**. Code, identifiers, code comments, commit messages and PRs are in **English**.
- **Spikes are throwaway.** Code goes in `spikes/<id>-<name>/` and outputs in `out/` (gitignored). Reports go in `docs/spikes/<id>-<name>.md` with question, setup, measured results and a recommendation. Spike code is never promoted: reimplement it properly.
- **Never commit media.** Test media lives in `media-samples/` (gitignored).

## Agent workflow

The main session is the **orchestrator**: it scopes the work, delegates to project agents, reviews what they return, keeps the docs consistent, commits, and talks to the owner. Agents never commit; the orchestrator integrates, reviews and commits.

- Agents (`.claude/agents/`):
  - `spike-runner` runs one spike and writes its report;
  - `tech-evaluator` covers one decision area and drafts its ADR as Proposed;
  - `design-reviewer` is a read-only critic, run before a decision is accepted or a document is final.
  - `module-implementer` builds one slice of product code in its own worktree;
  - `code-reviewer` is a read-only code critic, run before the orchestrator commits.
- Skills (`.claude/skills/`): `spike-report` (spike lifecycle) and `adr` (ADR lifecycle).
- **Parallelism:** independent work runs in parallel agents, one decision area or spike each. Work that shares a scarce tool (Docker daemon, GPU, the browser) runs in sequence. Product code is built one module per agent, each in its own git worktree, and integrates through the contract-first API spec.
- **Owner-only:** spending money, creating external accounts or API keys, physical checks (HDR colours, audio from the TV speakers), real media, and anything irreversible outside the repo. Ask for these up front and in batches; never block on them, work around and record what is pending.
- **Dev tools:** the orchestrator keeps the toolchain (WSL, Docker Desktop, ffmpeg, Node, Python) up to date on its own. Only steps that need the owner (UAC prompts, licences) go to them.

## Working with the owner

These agreements used to live only in Claude's local memory; they are here so they survive a change of machine or account.
- The owner is strong in Python and TS/JS. Development is AI-driven: Claude writes, the owner guides and reviews. Choose tech on quality, not familiarity.
- The owner speaks Italian, often by voice dictation (expect transcription noise). Reply in Italian.
- The owner wants **a working app, not proposals** ("Io non voglio proposte, io voglio l'app. Tu devi decidere"). Decide, build, record the decision, push at milestones.
- When a real choice needs the owner: plan mode, **one question at a time** (AskUserQuestion), plain language, the concrete consequence for them, recommended option first. Settle trivial alignments yourself.
- When the owner asks a question, answer it: don't change files or process unless asked.
- Be autonomous on dev tooling (install/update WSL, Docker, Node, ffmpeg); hand over only steps that physically need the owner (UAC prompts, licences).
- **Effort is proportional** (owner, 2026-11-05: "ha senso usarla solo se necessaria"). Claude decides the effort level (and model) of each agent and the size of each review. Heavy multi-agent reviews with adversarial verification only where a mistake is expensive: the Playback Decision Engine, Stream Delivery, data-loss or security paths, and the final integration (F2). Elsewhere one reviewer, or Claude's own check for small changes; mechanical edits are done inline, without agents.
  - **Clients are not critical like the backend** (owner, 2026-11-07, about the TV app: "usa un processo meno iterativo"). Build them in a few large slices, one agent per slice in sequence, with tests and one run on the real device at the end of each slice. Plans for client work are written by Claude without a reviewer. One external review per client, focused on the player and its protocol with the server (progress, resume, re-planning); Claude checks the rest.
- Living room (read over ADB on 2026-11-07): a **Haier H65C95EUX** 65" OLED, Android TV 11 with the Google TV launcher (Android 14, SDK 34, when read again on 2026-12-07), MediaTek MT5889 with a 32-bit userspace, 2.8 GB RAM. Audio comes from its **built-in Harman Kardon speakers**: there is no external AVR or soundbar. Since 2026-12-07 it is on **5 GHz Wi-Fi** through a TP-Link repeater with a wireless backhaul (a cable is not possible yet). That path loses about 1 % of the TCP segments: it carries 100 Mb/s in UDP, but one TCP connection gets 7–25 Mb/s, so the TV app loads the film over 6 connections (`docs/journal/2026-12-07-tv-buffering-tcp.md`). On the evening of 2026-12-07 the owner moved the TV to **Ethernet** (`eth0`, `192.168.1.33`), first through a powerline adapter (about 55 Mb/s) and then in a setup capped by a **100 Mb/s Ethernet link**, most likely the TV's own port (its speed cannot be read without root): 98.7 Mb/s measured with one connection, about 94 Mb/s of film, against 76–92 Mb/s for the library's full remuxes; which setup stays is the owner's call. Developer options and ADB over the network are on (port 5555; the address changes until the router reserves one: `192.168.1.8`, then `192.168.1.15` on 2026-11-07, with a randomized Wi‑Fi MAC); the laptop's FortiClient VPN blocks the LAN, so it must be off for ADB. Device evidence: `docs/spikes/S5-tv-client.md`; TV app decision: ADR 0008.
- Git remote: `origin` = https://github.com/soulsofarmony/pezzotflix.git over HTTPS (no SSH key, no `gh` on the original PC).

## Architectural invariants (from requirements)

- Services are independent containers (Video ≠ Music), each able to start, stop, update and be replaced on its own. One service failing must not take down the others.
- Media storage is external and mounted **read-only** into the Video Service. DB, cache, artwork and thumbnails live on separate volumes. The storage backend (host dir → disks → NAS) must be swappable without redesign.
- **Direct Play is preferred**; transcoding is a fallback. Never degrade the media when it isn't needed.
- Three delivery tiers must be designed in: **Direct Play** / **Direct Stream** (remux, video copied, audio possibly converted) / **Transcode**. Browsers rarely direct-play Blu-ray remuxes (MKV container, TrueHD/DTS-HD audio, PGS subs).
- Never assume one audio track per video, or one subtitle track. Detect all tracks.
- Never assume every Video is a Movie. The catalog includes Movie, Documentary, Series → Season → Episode, and Extra (attachable to other items).
- Ingest is **automatic-first, manually-correctable**. Unmatched or ambiguous items go to a "Da verificare" queue. Metadata is cached locally, so the library must work without the external API.
- Profiles share the library. Progress, history, watchlist and watched state are per profile. The MVP uses profile selection without auth; real auth comes with remote access.
- LAN-only for the MVP, but no logic may assume that client and server are on the same subnet.
- MVP: 1 streaming session. Architecture targets up to 3 heterogeneous sessions.
- Out of scope: ripping/remuxing (done externally), a recommendation engine, and Work→Edition→Version modeling (different cuts are separate items for now).

- Video Service is a **modular monolith** (one container) with module boundaries from `02-components.md`. Stream Delivery sits behind an internal interface so it can be extracted into a `video-worker` container later. Media processing always runs in child processes.
- The gateway serves the web client's static assets. The admin UI (unmatched queue, corrections) is a section of the web client.
- API is **contract-first**: a machine-readable spec in the repo is the source of truth and clients are generated from it. The control plane returns data-plane locators, and media URLs are authorized by a session token in the URL (native players can't set headers). The server composes Home. Client capabilities are declared by the client and can be overridden server-side per device. The MVP uses polling for notifications.
- Playback: **minimum necessary transformation**. Positions always use the original media timeline. Audio selection is quality-first (best track in the preferred language, minimal conversion). MVP ships full Direct Play and Direct Stream plus a minimal software Transcode **for sources up to 1080p only** (1 at a time, configurable, separate from the session limit). Sources above 1080p that need a Transcode go to 1080p SDR H.264 on the GPU when the server has a hardware backend ready (ADR 0010: `TRANSCODE_HWACCEL=nvenc` with `deploy/compose.gpu-nvidia.yaml`, full-chain probe at startup; qsv/vaapi later on the NAS); without one they are Direct Play/Direct Stream only (decision P2, a deviation from requirements §5.2 left only on hosts without a usable GPU). Never burn-in above 1080p; DV P5 and HLG above 1080p have no path. HDR10 on an SDR browser display is left to the browser (P5, pending the owner's colour check; if it fails, P2 reopens). PGS in the browser is rendered client-side (libpgs, S2/P3) from an extracted `.sup`; burn-in is the last resort and not for 4K. A playback failure automatically re-plans from the suspect dimension with the minimum change (doc 04 §8).

## Environment

- Dev and first real use: Windows 11 + Docker Desktop (WSL2). The final home server will be a NAS like the UGREEN NASync DXP2800 (Intel N100, Linux), so keep everything portable; the 4K GPU transcode runs on NVENC on the desktop today; on the NAS it needs a `qsv`/`vaapi` backend and `compose.gpu-intel.yaml` (ADR 0010 D8), to be measured there.
- Host tools: **Node 26.13 LTS** (project runtime, ADR 0001, `.nvmrc`), Python 3.12, ffmpeg/ffprobe ≥ 7 on PATH, Docker with Compose v2. No .NET or Go installed. Two dev machines so far:
  - **original PC** (desktop, now the home server): AMD Ryzen 5 3600X, 24 GB RAM since 2026-12-01 (8 + 16 GB, mixed modules at 2133 MT/s), C: almost full, so Docker data and WSL swap live on E: and WSL is capped at 12 GB (`.wslconfig`; 3 GB while the PC had 8 GB); Docker Desktop 4.99 (engine 29.9) on WSL 3.0.5, NVIDIA RTX 3060 Ti (driver 610.88 since 2026-12-01; NVENC works in the project image). S2/S3/H10 numbers come from here. Dev tools since 2026-11-27, all portable under `E:\Tools` except ffmpeg: prepend `E:\Tools\node-v26.13.0-win-x64` to PATH (the default `node` is 22); ffmpeg 8.1.2 via winget under `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_*\ffmpeg-8.1.2-full_build\bin` (an old 7.0 in `C:\Program Files` is also on PATH and breaks the integration tests: prepend 8.1.2); JDK 21 in `E:\Tools\jdk-21.*` as `JAVA_HOME`; Android SDK in `E:\Tools\android-sdk` (`clients/tv/local.properties`: `sdk.dir=E\:/Tools/android-sdk`), licence accepted on the owner's behalf. Local sample media differ from the laptop's, so `identify.integration` and `library-ingest.integration` fail here (30000 vs 30005 ms), and a few timing tests are flaky under full-suite load;
  - **laptop** (since 2026-11-05): Docker Desktop with engine 28.1, WSL 2.5.7, Intel iGPU + NVIDIA RTX 1000 Ada Laptop (driver 595.95, 16 GB to Docker). Node 26.13 is installed with nvm-windows but **not** made the default, because other projects need Node 22: prepend `C:\Users\SimoneMen\AppData\Local\nvm\v26.13.0` to PATH for project commands. ffmpeg 8.1.2 (Gyan build via winget, pinned to 8.1.*) is under `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_*\ffmpeg-8.1.2-full_build\bin`. Its NVENC needs driver ≥ 610, so GPU encoding on this host goes through the project image (jellyfin-ffmpeg) with `--gpus all -e NVIDIA_DRIVER_CAPABILITIES=all`.
- Bind mounts from NTFS into WSL2 containers are slow. Keep this in mind for scanning/watching (inotify does not propagate reliably from Windows paths).
- Main TV client: a native Android TV app (ADR 0008) on the owner's TV; the same APK should also run on an external Android TV box later. Apps on this TV can bitstream only AC-3/E-AC-3 (Atmos included, as JOC) and decode the rest. With no external audio system, lossless passthrough (TrueHD/Atmos, DTS-HD) is moot for now, but it stays designed in through per-device capabilities. **Known risk:** the TV has no Dolby Vision profile 7 decoder (only profiles 4, 5, 8, 9, 10), so P7 (FEL) falls back to HDR10; it is not an MVP requirement.
- Real media: the owner's first file (2026-11-07) is a typical library file, a 4K x265 HDR10 re-encode at about 20 Mbps with AC-3 5.1 ita + AAC 5.1 eng, PGS ita + SRT eng, in `media-samples/library/movies/`. Other test media are public samples. Treat PGS as likely.

## Repo map

- `docs/requirements/`: requirements
- `docs/architecture/`: design chain
- `docs/library-standard.md`: naming and folder standard for the media library, what the Identifier expects
- `docs/adr/`: decisions
- `docs/spikes/`: spike reports
- `docs/journal/`: session handoffs and reports (start here when resuming)
- `services/`: backend services
- `clients/`: web / tv / mobile
- `spikes/`: throwaway code
- `deploy/`: Docker Compose
- `media-samples/`: local test media (ignored)
