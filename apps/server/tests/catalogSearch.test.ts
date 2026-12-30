/**
 * Vérifie la recherche et le filtrage du catalogue multimédia,
 * la prise en compte des corrections manuelles,
 * la pagination et la validation des paramètres HTTP.
 */

import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach,
    vi
} from "vitest";

import {
    mkdtempSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { Server } from "node:http";

type DatabaseModule = typeof import("../src/db/database.js");

interface TestMediaOptions {
    sourceId?: number;
    parentId?: number;
    year?: number;
    artist?: string;
    sequenceNumber?: number;
}

interface SearchResponse {
    items: {
        mediaId: number;
        title: string;
        type: string;
        availability: string;
    }[];
    total: number;
    limit: number;
    offset: number;
}

let directory: string | undefined;
let database: DatabaseModule | undefined;
let server: Server | undefined;
let baseUrl: string;

function getDatabase() {
    if (!database) {
        throw new Error("Test database is not initialized");
    }

    return database.getDatabase();
}

function createSource(
    name: string,
    status = "available"
): number {
    const result = getDatabase().prepare(`
        INSERT INTO sources (
            name,
            type,
            location,
            status
        )
        VALUES (?, 'local', ?, ?)
    `).run(
        name,
        `/test/catalog/${name}`,
        status
    );

    return Number(result.lastInsertRowid);
}

function createMedia(
    type: string,
    title: string,
    options: TestMediaOptions = {}
): number {
    const result = getDatabase().prepare(`
        INSERT INTO media_items (
            type,
            title,
            release_year,
            artist,
            parent_id,
            sequence_number
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(
        type,
        title,
        options.year ?? null,
        options.artist ?? null,
        options.parentId ?? null,
        options.sequenceNumber ?? null
    );

    const mediaId = Number(result.lastInsertRowid);

    if (options.sourceId !== undefined) {
        getDatabase().prepare(`
            INSERT INTO media_files (
                source_id,
                media_id,
                relative_path,
                size_bytes,
                modified_at_ms
            )
            VALUES (?, ?, ?, ?, ?)
        `).run(
            options.sourceId,
            mediaId,
            `${mediaId}.mkv`,
            1024,
            Date.now()
        );
    }

    return mediaId;
}

async function search(
    path: string
): Promise<SearchResponse> {
    const response = await fetch(
        `${baseUrl}/api/media${path}`
    );

    expect(response.status).toBe(200);

    return await response.json() as SearchResponse;
}

describe("Media catalog search", () => {
    beforeEach(async () => {
        vi.resetModules();

        directory = mkdtempSync(
            join(tmpdir(), "metflix-catalog-search-")
        );

        vi.stubEnv(
            "DATABASE_PATH",
            join(directory, "test.sqlite")
        );

        database = await import("../src/db/database.js");

        database.initializeDatabase();

        const { default: app } =
            await import("../src/app.js");

        const httpServer = createServer(app);

        server = httpServer;

        await new Promise<void>((resolve, reject) => {
            httpServer.once("error", reject);

            httpServer.listen(
                0,
                "127.0.0.1",
                resolve
            );
        });

        const address = httpServer.address();

        if (!address || typeof address === "string") {
            throw new Error(
                "Unable to retrieve test server address"
            );
        }

        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
        try {
            const httpServer = server;

            if (httpServer?.listening) {
                await new Promise<void>((resolve, reject) => {
                    httpServer.close(error => {
                        if (error) {
                            reject(error);
                            return;
                        }

                        resolve();
                    });

                    httpServer.closeAllConnections();
                });
            }
        } finally {
            database?.closeDatabase();

            if (directory) {
                rmSync(directory, {
                    recursive: true,
                    force: true
                });
            }

            server = undefined;
            database = undefined;
            directory = undefined;

            vi.unstubAllEnvs();
        }
    });

    it("should search titles regardless of case and accents", async () => {
        const sourceId = createSource("Movies");

        const mediaId = createMedia(
            "movie",
            "Étoile lointaine",
            { sourceId }
        );

        createMedia(
            "movie",
            "Inception",
            { sourceId }
        );

        const result = await search(
            "/search?query=ETOILE"
        );

        expect(result.total).toBe(1);

        expect(result.items[0]?.mediaId).toBe(mediaId);
    });

    it("should search all six media types", async () => {
        const sourceId = createSource("Library");

        createMedia("movie", "Movie", { sourceId });

        const seriesId = createMedia(
            "series",
            "Series"
        );

        const seasonId = createMedia(
            "season",
            "Season 1",
            {
                parentId: seriesId,
                sequenceNumber: 1
            }
        );

        createMedia(
            "episode",
            "Episode 1",
            {
                sourceId,
                parentId: seasonId,
                sequenceNumber: 1
            }
        );

        const albumId = createMedia(
            "album",
            "Album"
        );

        createMedia(
            "track",
            "Track",
            {
                sourceId,
                parentId: albumId,
                sequenceNumber: 1
            }
        );

        const result = await search("/search");

        expect(result.total).toBe(6);

        expect(result.items.map(item => item.type)).toEqual(
            expect.arrayContaining([
                "movie",
                "series",
                "season",
                "episode",
                "album",
                "track"
            ])
        );
    });

    it("should combine media type and release year filters", async () => {
        const sourceId = createSource("Movies");

        const mediaId = createMedia(
            "movie",
            "Interstellar",
            {
                sourceId,
                year: 2014
            }
        );

        createMedia(
            "movie",
            "Inception",
            {
                sourceId,
                year: 2010
            }
        );

        const result = await search(
            "/search?type=movie&year=2014"
        );

        expect(result.total).toBe(1);

        expect(result.items[0]?.mediaId).toBe(mediaId);
    });

    it("should search and filter music by artist", async () => {
        const sourceId = createSource("Music");

        const albumId = createMedia(
            "album",
            "Random Access Memories",
            { artist: "Daft Punk" }
        );

        const trackId = createMedia(
            "track",
            "Get Lucky",
            {
                sourceId,
                parentId: albumId,
                artist: "Daft Punk"
            }
        );

        const result = await search(
            "/search?artist=daft&type=track"
        );

        expect(result.total).toBe(1);

        expect(result.items[0]?.mediaId).toBe(trackId);

        const generalSearch = await search(
            "/search?query=Daft%20Punk"
        );

        expect(generalSearch.total).toBe(2);
    });

    it("should use manually corrected metadata", async () => {
        const sourceId = createSource("Movies");

        const mediaId = createMedia(
            "movie",
            "Original Title",
            {
                sourceId,
                year: 1984
            }
        );

        getDatabase().prepare(`
            INSERT INTO media_metadata_overrides (
                media_id,
                overrides_json,
                updated_at_ms
            )
            VALUES (?, ?, ?)
        `).run(
            mediaId,
            JSON.stringify({
                title: "Corrected Title",
                releaseDate: "2021-10-22",
                genres: ["Science Fiction"],
                cast: ["Example Actor"]
            }),
            Date.now()
        );

        const corrected = await search(
            "/search?query=corrected&year=2021"
        );

        expect(corrected.total).toBe(1);

        expect(corrected.items[0]?.mediaId).toBe(mediaId);

        const filtered = await search(
            "/movies?genre=Science%20Fiction&actor=Example"
        );

        expect(filtered.total).toBe(1);

        const original = await search(
            "/search?query=Original"
        );

        expect(original.total).toBe(0);
    });

    it("should retain unavailable media but exclude orphan media", async () => {
        const sourceId = createSource(
            "Unavailable Movies",
            "unavailable"
        );

        const mediaId = createMedia(
            "movie",
            "Offline Movie",
            { sourceId }
        );

        createMedia(
            "movie",
            "Orphan Movie"
        );

        const result = await search(
            "/search?availability=unavailable"
        );

        expect(result.total).toBe(1);

        expect(result.items[0]?.mediaId).toBe(mediaId);

        expect(result.items[0]?.availability)
            .toBe("unavailable");

        const orphan = await search(
            "/search?query=Orphan"
        );

        expect(orphan.total).toBe(0);
    });

    it("should apply filters before pagination", async () => {
        const sourceId = createSource("Movies");

        createMedia(
            "movie",
            "Alpha",
            { sourceId }
        );

        createMedia(
            "movie",
            "Beta Space",
            { sourceId }
        );

        createMedia(
            "movie",
            "Gamma Space",
            { sourceId }
        );

        const result = await search(
            "/movies?query=space&limit=1&offset=1"
        );

        expect(result.total).toBe(2);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]?.title).toBe("Gamma Space");
        expect(result.limit).toBe(1);
        expect(result.offset).toBe(1);
    });

    it("should return an empty result when no media matches", async () => {
        const result = await search(
            "/search?query=Nonexistent"
        );

        expect(result.total).toBe(0);
        expect(result.items).toEqual([]);
    });

    it("should reject invalid search parameters", async () => {
        const invalidRequests = [
            "/search?type=invalid",
            "/search?availability=invalid",
            "/search?year=invalid",
            "/search?year=0",
            "/search?limit=0",
            "/search?limit=101",
            "/search?offset=-1",
            "/search?query=",
            "/search?query=one&query=two",
            "/movies?type=album"
        ];

        for (const path of invalidRequests) {
            const response = await fetch(
                `${baseUrl}/api/media${path}`
            );

            expect(response.status).toBe(400);
        }
    });
});