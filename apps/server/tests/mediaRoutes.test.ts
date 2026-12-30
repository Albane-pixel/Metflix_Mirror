/**
 * Vérifie les endpoints HTTP du catalogue multimédia.
 * Teste les catégories, la pagination, les hiérarchies,
 * les erreurs HTTP et les images mises en cache.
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
    createServer
} from "node:http";

import type {
    Server
} from "node:http";

import {
    mkdtemp,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

describe("Media catalog API", () => {
    let temporaryDirectory: string;

    let server: Server | null = null;

    let baseUrl: string;

    let database: typeof import(
        "../src/db/database.js"
    );

    let mediaRepository: typeof import(
        "../src/db/mediaRepository.js"
    );

    let fileRepository: typeof import(
        "../src/db/mediaFileRepository.js"
    );

    let metadataRepository: typeof import(
        "../src/db/metadataRepository.js"
    );

    beforeEach(async () => {
        vi.resetModules();

        temporaryDirectory = await mkdtemp(
            join(tmpdir(), "metflix-media-api-")
        );

        vi.stubEnv(
            "DATABASE_PATH",
            join(temporaryDirectory, "test.db")
        );

        database = await import(
            "../src/db/database.js"
        );

        mediaRepository = await import(
            "../src/db/mediaRepository.js"
        );

        fileRepository = await import(
            "../src/db/mediaFileRepository.js"
        );

        metadataRepository = await import(
            "../src/db/metadataRepository.js"
        );

        database.initializeDatabase();

        const { default: app } =
            await import("../src/app.js");

        const httpServer = createServer(app);

        server = httpServer;

        await new Promise<void>((resolve, reject) => {
            httpServer.once("error", reject);

            httpServer.listen(0, "127.0.0.1", () => {
                resolve();
            });
        });

        const address = httpServer.address();

        if (!address || typeof address === "string") {
            throw new Error("Unable to start test server");
        }

        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
        try {
            const httpServer = server;

            if (httpServer) {
                await new Promise<void>((resolve, reject) => {
                    httpServer.close(error => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    });

                    httpServer.closeAllConnections();
                });

                server = null;
            }

        } finally {
            try {
                database?.closeDatabase();
            } finally {
                vi.unstubAllEnvs();

                await rm(temporaryDirectory, {
                    recursive: true,
                    force: true
                });
            }
        }
    });

    function createSource(
        name: string,
        status = "available",
        type: "local" | "smb" = "local"
    ): number {
        const location = type === "local"
            ? `/test/${name}`
            : `smb://test-server/${name}`;

        const result = database.getDatabase().prepare(`
            INSERT INTO sources (
                name,
                type,
                location,
                status
            )
            VALUES (?, ?, ?, ?)
        `).run(
            name,
            type,
            location,
            status
        );

        return Number(result.lastInsertRowid);
    }

    function addFile(
        mediaId: number,
        sourceId: number,
        relativePath: string
    ): void {
        const fileId = fileRepository.upsertMediaFile({
            sourceId,
            relativePath,
            sizeBytes: 1000,
            modifiedAtMs: Date.now()
        });

        fileRepository.associateMediaFile(
            fileId,
            mediaId
        );
    }

    function createMovie(
        sourceId: number,
        title: string
    ): number {
        const mediaId = mediaRepository.createMedia({
            type: "movie",
            title
        });

        addFile(
            mediaId,
            sourceId,
            `${title}.mkv`
        );

        return mediaId;
    }

    function createHierarchy(sourceId: number) {
        const seriesId = mediaRepository.createMedia({
            type: "series",
            title: "Test Series"
        });

        const seasonId = mediaRepository.createMedia({
            type: "season",
            title: "Season 1",
            parentId: seriesId,
            sequenceNumber: 1
        });

        const episodeId = mediaRepository.createMedia({
            type: "episode",
            title: "Episode 1",
            parentId: seasonId,
            sequenceNumber: 1
        });

        addFile(
            episodeId,
            sourceId,
            "Test.Series.S01E01.mkv"
        );

        const albumId = mediaRepository.createMedia({
            type: "album",
            title: "Test Album"
        });

        const trackId = mediaRepository.createMedia({
            type: "track",
            title: "Test Track",
            parentId: albumId,
            sequenceNumber: 1
        });

        addFile(
            trackId,
            sourceId,
            "Test Track.mp3"
        );

        return {
            seriesId,
            seasonId,
            episodeId,
            albumId,
            trackId
        };
    }

    it("should expose the catalog categories and summary", async () => {
        const sourceId = createSource("Main");

        createMovie(sourceId, "Interstellar");

        createHierarchy(sourceId);

        const response = await fetch(
            `${baseUrl}/api/media`
        );

        expect(response.status).toBe(200);

        const catalog = await response.json();

        expect(catalog.movies).toHaveLength(1);
        expect(catalog.series).toHaveLength(1);
        expect(catalog.albums).toHaveLength(1);

        const summaryResponse = await fetch(
            `${baseUrl}/api/media/summary`
        );

        expect(summaryResponse.status).toBe(200);

        expect(
            await summaryResponse.json()
        ).toEqual({
            movies: 1,
            series: 1,
            seasons: 1,
            episodes: 1,
            albums: 1,
            tracks: 1,
            playableItems: 3,
            files: 3
        });

        for (const category of [
            "movies",
            "series",
            "albums"
        ]) {
            const categoryResponse = await fetch(
                `${baseUrl}/api/media/${category}`
            );

            expect(categoryResponse.status).toBe(200);

            const result = await categoryResponse.json();

            expect(result.total).toBe(1);
            expect(result.items).toHaveLength(1);
        }
    });

    it("should paginate media lists and reject invalid pagination", async () => {
        const sourceId = createSource("Main");

        createMovie(sourceId, "Zulu");
        createMovie(sourceId, "Alpha");
        createMovie(sourceId, "Beta");

        const response = await fetch(
            `${baseUrl}/api/media/movies?limit=1&offset=1`
        );

        expect(response.status).toBe(200);

        const result = await response.json();

        expect(result).toMatchObject({
            total: 3,
            limit: 1,
            offset: 1
        });

        expect(result.items).toHaveLength(1);
        expect(result.items[0].title).toBe("Beta");

        for (const query of [
            "limit=0",
            "limit=101",
            "offset=-1",
            "limit=invalid"
        ]) {
            const invalid = await fetch(
                `${baseUrl}/api/media/movies?${query}`
            );

            expect(invalid.status).toBe(400);
        }
    });

    it("should retrieve media children", async () => {
        const sourceId = createSource("Main");

        const hierarchy = createHierarchy(sourceId);

        const seasons = await fetch(
            `${baseUrl}/api/media/${hierarchy.seriesId}/children`
        );

        expect(seasons.status).toBe(200);

        expect(
            await seasons.json()
        ).toMatchObject({
            total: 1,

            items: [
                {
                    mediaId: hierarchy.seasonId,
                    type: "season"
                }
            ]
        });

        const episodes = await fetch(
            `${baseUrl}/api/media/${hierarchy.seasonId}/children`
        );

        expect(episodes.status).toBe(200);

        expect(
            await episodes.json()
        ).toMatchObject({
            total: 1,

            items: [
                {
                    mediaId: hierarchy.episodeId,
                    type: "episode"
                }
            ]
        });

        const tracks = await fetch(
            `${baseUrl}/api/media/${hierarchy.albumId}/children`
        );

        expect(tracks.status).toBe(200);

        expect(
            await tracks.json()
        ).toMatchObject({
            total: 1,

            items: [
                {
                    mediaId: hierarchy.trackId,
                    type: "track"
                }
            ]
        });
    });

    it("should retrieve media details and handle invalid or missing media", async () => {
        const sourceId = createSource("Main");

        const movieId = createMovie(
            sourceId,
            "Interstellar"
        );

        const response = await fetch(
            `${baseUrl}/api/media/${movieId}`
        );

        expect(response.status).toBe(200);

        expect(
            await response.json()
        ).toMatchObject({
            mediaId: movieId,
            title: "Interstellar",
            playable: true,
            availability: "available"
        });

        const missing = await fetch(
            `${baseUrl}/api/media/99999`
        );

        expect(missing.status).toBe(404);

        const invalid = await fetch(
            `${baseUrl}/api/media/invalid`
        );

        expect(invalid.status).toBe(400);

        const hiddenMediaId = mediaRepository.createMedia({
            type: "movie",
            title: "Movie Without Files"
        });

        const hidden = await fetch(
            `${baseUrl}/api/media/${hiddenMediaId}`
        );

        expect(hidden.status).toBe(404);
    });

    it("should serve cached artwork through a local URL", async () => {
        const sourceId = createSource("Main");

        const mediaId = createMovie(
            sourceId,
            "Test Movie"
        );

        const posterUrl =
            "https://image.tmdb.org/t/p/w500/test.png";

        metadataRepository.saveCachedMetadata(
            mediaId,
            {
                provider: "tmdb",
                externalId: 100,
                type: "movie",
                title: "Test Movie",
                overview: null,
                releaseDate: null,
                runtimeMinutes: 120,
                posterUrl,
                backdropUrl: null,
                genres: [],
                cast: []
            },
            "en-US"
        );

        const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0c0AAAAASUVORK5CYII=",
            "base64"
        );

        metadataRepository.saveCachedArtwork(
            mediaId,
            "poster",
            posterUrl,
            "image/png",
            image
        );

        const mediaResponse = await fetch(
            `${baseUrl}/api/media/${mediaId}`
        );

        const media = await mediaResponse.json();

        expect(media.posterCached).toBe(true);

        expect(media.posterUrl).toBe(
            `/api/media/${mediaId}/artwork/poster`
        );

        const artworkResponse = await fetch(
            `${baseUrl}${media.posterUrl}`
        );

        expect(artworkResponse.status).toBe(200);

        expect(
            artworkResponse.headers.get("content-type")
        ).toContain("image/png");

        const received = Buffer.from(
            await artworkResponse.arrayBuffer()
        );

        expect(received.equals(image)).toBe(true);

        const missingArtwork = await fetch(
            `${baseUrl}/api/media/${mediaId}/artwork/backdrop`
        );

        expect(missingArtwork.status).toBe(404);

        const invalidKind = await fetch(
            `${baseUrl}/api/media/${mediaId}/artwork/invalid`
        );

        expect(invalidKind.status).toBe(400);
    });

    it("should keep unavailable media visible and preserve metadata routes", async () => {
        const sourceId = createSource(
            "Offline",
            "unavailable",
            "smb"
        );

        const movieId = createMovie(
            sourceId,
            "Offline Movie"
        );

        const response = await fetch(
            `${baseUrl}/api/media/${movieId}`
        );

        expect(response.status).toBe(200);

        const media = await response.json();

        expect(media.availability).toBe("unavailable");

        expect(media.files[0]).toMatchObject({
            sourceType: "smb",
            availability: "unavailable"
        });

        expect(media.files[0]).not.toHaveProperty(
            "location"
        );

        const metadata = await fetch(
            `${baseUrl}/api/media/${movieId}/metadata`
        );

        expect(metadata.status).toBe(200);

        expect(
            await metadata.json()
        ).toMatchObject({
            mediaId: movieId,
            title: "Offline Movie"
        });
    });
});