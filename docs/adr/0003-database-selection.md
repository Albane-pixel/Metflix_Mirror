# ADR-003 — Database Technology Selection

**Project:** Metflix

## 1. Context

Metflix is a media center designed for home use. The Desktop application runs on Linux, and the backend is developed using Node.js, TypeScript, Express, and WebSocket. The Web remote control communicates with the backend over the local network.

The server must persistently store the information required by the media library and the application:

- Local and network media sources (SMB).
- Movies, TV series, episodes, albums, and tracks, along with their metadata.
- Media scanning and local cache information.
- Favorites, watched/unwatched status, and playback progress.
- Paired devices and required session information.

The EpiKodi project specification requires the media library to remain accessible when media sources are unavailable or external APIs cannot be reached. It also requires an application that can be distributed on Linux.

The objective is therefore to select a relational database that ensures data persistence and integrity without adding unnecessary complexity to the installation and operation of the product.

## 2. Solutions Considered

### SQLite

SQLite is an embedded relational database engine. It runs within the process that uses the library and stores data in a local file. It does not require a separate database server.

### PostgreSQL

PostgreSQL is a relational database management system based on a client-server architecture. It runs as a separate service and is particularly suited to systems requiring high concurrency, centralized data management, or advanced SQL features.

## 3. Comparison

| Criterion | SQLite | PostgreSQL |
| --- | --- | --- |
| Separate database server | No — engine embedded in the backend | Yes — separate database service |
| Offline operation | Yes — data stored locally | Yes — if the service is available locally |
| Ease of installation | Excellent — no database instance to configure | Moderate — service and access settings required |
| Deployment in a desktop application | Well suited — no external service to distribute | More complex — an additional service is required |
| Handling many concurrent writes | Limited — one write transaction at a time | Excellent — concurrent writes are supported |
| Suitability for Metflix | **Excellent** — local storage and low complexity | Excessive at this stage — additional administration for a moderate workload |

SQLite is particularly suited to local, standalone applications, while PostgreSQL is better suited to centralized applications requiring a high level of concurrent access. As Metflix is a media center designed for home use, SQLite better meets the project's requirements.

Actual performance will depend on data volume, queries, indexes, storage media, and concurrency.

## 4. Decision

**SQLite is selected as the database engine for Metflix.**

PostgreSQL is not rejected for reasons of reliability or quality; its advantages are simply less relevant to the current architecture.

## 5. Architecture Integration

The backend will be solely responsible for database access. The Desktop and Remote clients will use the backend interfaces rather than accessing the SQLite file directly.

The database file will remain on the machine hosting the backend, in a writable data directory separate from the installed application package. SMB sources may contain media files, but must not host the SQLite database file.

The database will primarily store structured data and references to media files. Video files, audio files, and large cached images can remain in the file system.

## 6. Consequences and Precautions

- **Concurrent writes:** SQLite allows only one write transaction at a time. Write contention must be minimized during media scans.
- **Local storage:** the SQLite file must remain on the machine hosting the backend, rather than on an SMB share.
- **Security:** protect the database file and never store SMB credentials or other secrets in plain text.
- **Compatibility:** ensure that the selected SQLite driver works with Node.js, the CI pipeline, and Linux packaging.

The choice of Node.js driver and any ORM will be determined in subsequent tasks.

## 7. Conditions for Reassessment

The decision will be reassessed if requirements evolve toward a database shared by multiple backend instances, storage on a separate machine, high write concurrency, or a centralized multi-user service. A migration to PostgreSQL could then be considered, with adjustments to the database schema, queries, and migrations.

## 8. References

- EpiKodi PGE3 project specification, sections 02-B, 02-C, 02-D, and 02-F (Linux application, media library, playback, and remote control).
- SQLite — [Appropriate Uses For SQLite](https://www.sqlite.org/whentouse.html)
- SQLite — [Write-Ahead Logging](https://www.sqlite.org/wal.html)
- SQLite — [SQLite Over a Network](https://www.sqlite.org/useovernet.html)
- SQLite — [Foreign Key Support](https://www.sqlite.org/foreignkeys.html)
- PostgreSQL — [Architectural Fundamentals](https://www.postgresql.org/docs/18/tutorial-arch.html)
