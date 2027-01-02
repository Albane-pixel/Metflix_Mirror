/**
 * Vérifie la persistance et la mise en cache des métadonnées.
 * Teste le fonctionnement hors ligne, le rafraîchissement,
 * le stockage des images et la suppression des données.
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
    mkdtemp,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify(data), {
        status: 200,
        headers: {
            "Content-Type": "application/json"
        }
    });
}

const imageData = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0c0AAAAASUVORK5CYII=",
    "base64"
);

function imageResponse(): Response {
    return new Response(new Uint8Array(imageData), {
        status: 200,
        headers: {
            "Content-Type": "image/png"
        }
    });
}

function createFetchMock() {
    return vi.fn<typeof fetch>();
}

describe("Metadata cache", () => {
    let temporaryDirectory: string;

    let database: typeof import(
        "../src/db/database.js"
    );

    let mediaRepository: typeof import(
        "../src/db/mediaRepository.js"
    );

    let metadataRepository: typeof import(
        "../src/db/metadataRepository.js"
    );

    let enricher: typeof import(
        "../src/library/enricher.js"
    );

    let fetchMock: ReturnType<typeof createFetchMock>;

    const config = {
        tmdbAccessToken: "test-token",
        tmdbLanguage: "en-US",
        musicBrainzContact: "https://example.com/metflix"
    };

    beforeEach(async () => {
        vi.resetModules();

        temporaryDirectory = await mkdtemp(
            join(tmpdir(), "metflix-metadata-cache-")
        );

        vi.stubEnv(
            "DATABASE_PATH",
            join(temporaryDirectory, "test.db")
        );

        fetchMock = createFetchMock();

        vi.stubGlobal("fetch", fetchMock);

        database = await import(
            "../src/db/database.js"
        );

        mediaRepository = await import(
            "../src/db/mediaRepository.js"
        );

        metadataRepository = await import(
            "../src/db/metadataRepository.js"
        );

        enricher = await import(
            "../src/library/enricher.js"
        );

        database.initializeDatabase();
    });

    afterEach(async () => {
        try {
            database?.closeDatabase();
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();

            await rm(temporaryDirectory, {
                recursive: true,
                force: true
            });
        }
    });

    function createMovie(): number {
        return mediaRepository.createMedia({
            type: "movie",
            title: "Test Movie",
            releaseYear: 2020
        });
    }

    function queueMovieResponses(
        overview = "Test description",
        posterPath = "/poster.png",
        artworkResponse = imageResponse()
    ): void {
        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                results: [
                    {
                        id: 100,
                        title: "Test Movie",
                        original_title: "Test Movie",
                        release_date: "2020-01-01"
                    }
                ]
            })
        );

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                id: 100,
                title: "Test Movie",
                overview,
                release_date: "2020-01-01",
                runtime: 120,
                poster_path: posterPath,
                backdrop_path: null,

                genres: [
                    {
                        id: 1,
                        name: "Drama"
                    }
                ],

                credits: {
                    cast: [
                        {
                            name: "Test Actor"
                        }
                    ]
                }
            })
        );

        fetchMock.mockResolvedValueOnce(artworkResponse);
    }

    it("should persist metadata and artwork and reuse the cache after restart", async () => {
        const mediaId = createMovie();

        queueMovieResponses();

        const result = await enricher.enrichMedia(
            mediaId,
            config
        );

        expect(result).toMatchObject({
            title: "Test Movie",
            overview: "Test description",
            runtimeMinutes: 120
        });

        // Simulate a server restart
        database.closeDatabase();
        database.initializeDatabase();

        const cached =
            metadataRepository.getCachedMetadata(mediaId);

        expect(cached?.metadata).toEqual(result);

        const artwork =
            metadataRepository.getCachedArtwork(
                mediaId,
                "poster"
            );

        expect(artwork?.mimeType).toBe("image/png");
        expect(artwork?.data.equals(imageData)).toBe(true);

        fetchMock.mockClear();

        const secondResult = await enricher.enrichMedia(
            mediaId,
            config
        );

        expect(secondResult).toEqual(result);

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("should refresh metadata and artwork when requested", async () => {
        const mediaId = createMovie();

        queueMovieResponses();

        await enricher.enrichMedia(
            mediaId,
            config
        );

        queueMovieResponses(
            "Updated description",
            "/updated-poster.png"
        );

        const result = await enricher.enrichMedia(
            mediaId,
            config,
            {
                forceRefresh: true
            }
        );

        expect(result?.overview).toBe(
            "Updated description"
        );

        const cached =
            metadataRepository.getCachedMetadata(mediaId);

        expect(cached?.metadata.overview).toBe(
            "Updated description"
        );

        const artwork =
            metadataRepository.getCachedArtwork(
                mediaId,
                "poster"
            );

        expect(artwork?.sourceUrl).toContain(
            "/updated-poster.png"
        );

        expect(fetchMock).toHaveBeenCalledTimes(6);
    });

    it("should use expired cached metadata when the provider is offline", async () => {
        const mediaId = createMovie();

        queueMovieResponses();

        const firstResult = await enricher.enrichMedia(
            mediaId,
            config
        );

        const firstCache =
            metadataRepository.getCachedMetadata(mediaId);

        fetchMock.mockRejectedValueOnce(
            new Error("Network unavailable")
        );

        const result = await enricher.enrichMedia(
            mediaId,
            config,
            {
                maxAgeMs: 0
            }
        );

        expect(result).toEqual(firstResult);

        const cached =
            metadataRepository.getCachedMetadata(mediaId);

        expect(cached?.fetchedAtMs).toBe(
            firstCache?.fetchedAtMs
        );

        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it("should preserve metadata when artwork cannot be downloaded", async () => {
        const mediaId = createMovie();

        queueMovieResponses(
            "Test description",
            "/poster.png",

            new Response(null, {
                status: 503
            })
        );

        const result = await enricher.enrichMedia(
            mediaId,
            config
        );

        expect(result).not.toBeNull();

        expect(
            metadataRepository.getCachedMetadata(mediaId)
        ).not.toBeNull();

        expect(
            metadataRepository.getCachedArtwork(
                mediaId,
                "poster"
            )
        ).toBeNull();
    });

    it("should delete metadata and artwork when a media item is deleted", async () => {
        const mediaId = createMovie();

        queueMovieResponses();

        await enricher.enrichMedia(
            mediaId,
            config
        );

        expect(
            metadataRepository.getCachedMetadata(mediaId)
        ).not.toBeNull();

        expect(
            metadataRepository.getCachedArtwork(
                mediaId,
                "poster"
            )
        ).not.toBeNull();

        expect(
            mediaRepository.deleteMedia(mediaId)
        ).toBe(true);

        expect(
            metadataRepository.getCachedMetadata(mediaId)
        ).toBeNull();

        expect(
            metadataRepository.getCachedArtwork(
                mediaId,
                "poster"
            )
        ).toBeNull();
    });
});