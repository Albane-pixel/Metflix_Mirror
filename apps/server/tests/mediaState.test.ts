/**
 * Vérifie la gestion des favoris et du statut de visionnage,
 * leur persistance, leur propagation dans la hiérarchie
 * multimédia et leur utilisation dans les filtres REST.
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

interface MediaResponse {
    mediaId: number;
    favorite: boolean;
    watched: boolean | null;
    videoCount: number;
    watchedVideoCount: number;
}

interface SearchResponse {
    items: MediaResponse[];
    total: number;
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

function createSource(): number {
    const result = getDatabase().prepare(`
        INSERT INTO sources (
            name,
            type,
            location,
            status
        )
        VALUES (?, 'local', ?, 'available')
    `).run(
        "Library",
        "/test/media-state"
    );

    return Number(result.lastInsertRowid);
}

function createMedia(
    type: string,
    title: string,
    sourceId?: number,
    parentId?: number
): number {
    const result = getDatabase().prepare(`
        INSERT INTO media_items (
            type,
            title,
            parent_id
        )
        VALUES (?, ?, ?)
    `).run(
        type,
        title,
        parentId ?? null
    );

    const mediaId = Number(result.lastInsertRowid);

    if (sourceId !== undefined) {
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
            sourceId,
            mediaId,
            `${mediaId}.mkv`,
            1024,
            Date.now()
        );
    }

    return mediaId;
}

async function getMedia(
    mediaId: number
): Promise<MediaResponse> {
    const response = await fetch(
        `${baseUrl}/api/media/${mediaId}`
    );

    expect(response.status).toBe(200);

    return await response.json() as MediaResponse;
}

async function updateState(
    mediaId: number,
    field: "favorite" | "watched",
    value: unknown
): Promise<Response> {
    return fetch(
        `${baseUrl}/api/media/${mediaId}/${field}`,
        {
            method: "PUT",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                [field]: value
            })
        }
    );
}

async function search(
    query: string
): Promise<SearchResponse> {
    const response = await fetch(
        `${baseUrl}/api/media/search?${query}`
    );

    expect(response.status).toBe(200);

    return await response.json() as SearchResponse;
}

describe("Media state", () => {
    beforeEach(async () => {
        vi.resetModules();

        directory = mkdtempSync(
            join(tmpdir(), "metflix-media-state-")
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

    it("should return default media states", async () => {
        const sourceId = createSource();

        const movieId = createMedia(
            "movie",
            "Interstellar",
            sourceId
        );

        const media = await getMedia(movieId);

        expect(media.favorite).toBe(false);
        expect(media.watched).toBe(false);
        expect(media.videoCount).toBe(1);
        expect(media.watchedVideoCount).toBe(0);
    });

    it("should add and remove favorites", async () => {
        const sourceId = createSource();

        const mediaId = createMedia(
            "movie",
            "Inception",
            sourceId
        );

        const added = await updateState(
            mediaId,
            "favorite",
            true
        );

        expect(added.status).toBe(200);

        expect((await getMedia(mediaId)).favorite)
            .toBe(true);

        const repeated = await updateState(
            mediaId,
            "favorite",
            true
        );

        expect(repeated.status).toBe(200);

        const removed = await updateState(
            mediaId,
            "favorite",
            false
        );

        expect(removed.status).toBe(200);

        expect((await getMedia(mediaId)).favorite)
            .toBe(false);
    });

    it("should update watched status independently of favorites", async () => {
        const sourceId = createSource();

        const mediaId = createMedia(
            "movie",
            "Dune",
            sourceId
        );

        expect(
            (await updateState(mediaId, "favorite", true)).status
        ).toBe(200);

        expect(
            (await updateState(mediaId, "watched", true)).status
        ).toBe(200);

        let media = await getMedia(mediaId);

        expect(media.favorite).toBe(true);
        expect(media.watched).toBe(true);
        expect(media.watchedVideoCount).toBe(1);

        expect(
            (await updateState(mediaId, "favorite", false)).status
        ).toBe(200);

        media = await getMedia(mediaId);

        expect(media.favorite).toBe(false);
        expect(media.watched).toBe(true);

        expect(
            (await updateState(mediaId, "watched", false)).status
        ).toBe(200);

        expect((await getMedia(mediaId)).watched)
            .toBe(false);
    });

    it("should calculate watched status for seasons and series", async () => {
        const sourceId = createSource();

        const seriesId = createMedia(
            "series",
            "Example Series"
        );

        const seasonId = createMedia(
            "season",
            "Season 1",
            undefined,
            seriesId
        );

        const firstEpisodeId = createMedia(
            "episode",
            "Episode 1",
            sourceId,
            seasonId
        );

        const secondEpisodeId = createMedia(
            "episode",
            "Episode 2",
            sourceId,
            seasonId
        );

        expect(
            (await updateState(
                firstEpisodeId,
                "watched",
                true
            )).status
        ).toBe(200);

        let season = await getMedia(seasonId);

        expect(season.videoCount).toBe(2);
        expect(season.watchedVideoCount).toBe(1);
        expect(season.watched).toBe(false);

        expect((await getMedia(seriesId)).watched)
            .toBe(false);

        expect(
            (await updateState(
                secondEpisodeId,
                "watched",
                true
            )).status
        ).toBe(200);

        season = await getMedia(seasonId);

        expect(season.watchedVideoCount).toBe(2);
        expect(season.watched).toBe(true);

        expect((await getMedia(seriesId)).watched)
            .toBe(true);

        expect(
            (await updateState(
                firstEpisodeId,
                "watched",
                false
            )).status
        ).toBe(200);

        expect((await getMedia(seriesId)).watched)
            .toBe(false);
    });

    it("should support music favorites without watched status", async () => {
        const sourceId = createSource();

        const albumId = createMedia(
            "album",
            "Example Album"
        );

        const trackId = createMedia(
            "track",
            "Example Track",
            sourceId,
            albumId
        );

        expect(
            (await updateState(albumId, "favorite", true)).status
        ).toBe(200);

        expect((await getMedia(albumId)).favorite)
            .toBe(true);

        expect((await getMedia(albumId)).watched)
            .toBeNull();

        expect((await getMedia(trackId)).watched)
            .toBeNull();

        expect(
            (await updateState(trackId, "watched", true)).status
        ).toBe(422);
    });

    it("should filter favorites and watched media", async () => {
        const sourceId = createSource();

        const firstId = createMedia(
            "movie",
            "Interstellar",
            sourceId
        );

        const secondId = createMedia(
            "movie",
            "Inception",
            sourceId
        );

        expect(
            (await updateState(firstId, "favorite", true)).status
        ).toBe(200);

        expect(
            (await updateState(firstId, "watched", true)).status
        ).toBe(200);

        const favorites = await search("favorite=true");

        expect(favorites.total).toBe(1);
        expect(favorites.items[0]?.mediaId).toBe(firstId);

        const unwatched = await search(
            "type=movie&watched=false"
        );

        expect(unwatched.total).toBe(1);
        expect(unwatched.items[0]?.mediaId).toBe(secondId);

        const combined = await search(
            "favorite=true&watched=true"
        );

        expect(combined.total).toBe(1);
        expect(combined.items[0]?.mediaId).toBe(firstId);

        const nonFavorites = await search(
            "favorite=false"
        );

        expect(nonFavorites.total).toBe(1);
        expect(nonFavorites.items[0]?.mediaId).toBe(secondId);
    });

    it("should persist media states after reopening the database", async () => {
        const sourceId = createSource();

        const mediaId = createMedia(
            "movie",
            "Persistent Movie",
            sourceId
        );

        expect(
            (await updateState(mediaId, "favorite", true)).status
        ).toBe(200);

        expect(
            (await updateState(mediaId, "watched", true)).status
        ).toBe(200);

        if (!database) {
            throw new Error("Database is not initialized");
        }

        database.closeDatabase();

        database.initializeDatabase();

        const media = await getMedia(mediaId);

        expect(media.favorite).toBe(true);
        expect(media.watched).toBe(true);
    });

    it("should delete media states when their media is deleted", async () => {
        const sourceId = createSource();

        const mediaId = createMedia(
            "movie",
            "Deleted Movie",
            sourceId
        );

        expect(
            (await updateState(mediaId, "favorite", true)).status
        ).toBe(200);

        getDatabase().prepare(`
            DELETE FROM media_items
            WHERE id = ?
        `).run(mediaId);

        const state = getDatabase().prepare(`
            SELECT *
            FROM media_state
            WHERE media_id = ?
        `).get(mediaId);

        expect(state).toBeUndefined();
    });

    it("should reject invalid requests and nonexistent media", async () => {
        const sourceId = createSource();

        const mediaId = createMedia(
            "movie",
            "Movie",
            sourceId
        );

        expect(
            (await updateState(
                mediaId,
                "favorite",
                "true"
            )).status
        ).toBe(400);

        expect(
            (await updateState(
                mediaId,
                "watched",
                1
            )).status
        ).toBe(400);

        expect(
            (await updateState(
                999999,
                "favorite",
                true
            )).status
        ).toBe(404);

        const invalidFilter = await fetch(
            `${baseUrl}/api/media/search?favorite=invalid`
        );

        expect(invalidFilter.status).toBe(400);

        const invalidWatched = await fetch(
            `${baseUrl}/api/media/search?watched=invalid`
        );

        expect(invalidWatched.status).toBe(400);
    });
});