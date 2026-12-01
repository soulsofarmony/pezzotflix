# Architecture Decision Records

Una decisione architetturale o tecnologica = un file `NNNN-titolo-breve.md`, a partire da [0000-template.md](0000-template.md).

Nessuna scelta di stack entra nel codice senza un ADR in stato **Accepted**.

| ADR | Titolo | Stato |
|---|---|---|
| [0001](0001-runtime-backend-typescript-node-fastify.md) | Runtime backend: TypeScript su Node.js 26 LTS con Fastify 5 | Accepted |
| [0002](0002-database-sqlite-drizzle.md) | Database: SQLite (WAL) con better-sqlite3 e Drizzle ORM | Accepted |
| [0003](0003-streaming-hls-fmp4-segmenter.md) | Streaming: HLS fMP4 VOD con segmenter proprio | Accepted |
| [0004](0004-contratto-api-openapi-3-1.md) | Contratto API: OpenAPI 3.1 scritto a mano, validazione da spec, codegen TS e Kotlin | Accepted |
| [0005](0005-web-client-react-vite.md) | Web client: React 19 con Vite 8, hls.js e libpgs | Accepted |
| [0006](0006-deploy-e-gateway.md) | Deploy Docker Compose e gateway Caddy | Accepted |
| [0007](0007-provider-metadata-e-offline.md) | Provider dei metadata (TMDB + base durevole Wikidata) e funzionamento offline | Accepted |
| [0008](0008-client-tv-kotlin-compose-media3.md) | Client TV: app Android nativa in Kotlin con Compose for TV e Media3 | Accepted |
| [0009](0009-trickplay-anteprime-seek.md) | Trickplay: anteprime sulla barra di seek | Accepted |
| [0010](0010-transcode-accelerazione-hardware.md) | Transcode con accelerazione hardware per le sorgenti oltre 1080p | Accepted |

La valutazione completa delle aree tecnologiche è in [05 — Valutazione tecnologica](../architecture/05-technology-evaluation.md).

ADR previste, con numero da assegnare quando servono: thumbnail degli episodi (il trickplay è nell'ADR 0009), CI ospitata, backup fuori dall'host.
