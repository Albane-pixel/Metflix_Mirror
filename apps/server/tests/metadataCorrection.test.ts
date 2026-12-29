/**
 * Vérifie la recherche de candidats, les sélections manuelles,
 * la conservation des corrections et leur réinitialisation.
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

function createFetchMock() {
    return vi.fn<typeof fetch>();
}

describe("Manual metadata correction", () => {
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

    let correctionRepository: typeof import(
        "../src/db/metadataCorrectionRepository.js"
    );

    let correctionService: typeof import(
        "../src/library/metadataCorrectionService.js"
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
            join(tmpdir(), "metflix-metadata-correction-")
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

        correctionRepository = await import(
            "../src/db/metadataCorrectionRepository.js"
        );

        correctionService = await import(
            "../src/library/metadataCorrectionService.js"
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
            title: "Incorrect Movie"
        });
    }

    function queueMovieDetails(
        id: number,
        title: string,
        overview = "External description"
    ): void {
        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                id,
                title,
                overview,
                release_date: "2020-01-01",
                runtime: 120
            })
        );
    }

    it("should return several candidates and persist the selected movie", async () => {
        const mediaId = createMovie();

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                results: [
                    {
                        id: 100,
                        title: "Test Movie",
                        release_date: "2000-01-01"
                    },
                    {
                        id: 200,
                        title: "Test Movie",
                        release_date: "2020-01-01"
                    }
                ]
            })
        );

        const candidates =
            await correctionService.searchMetadataCandidates(
                mediaId,
                "Test Movie",
                undefined,
                undefined,
                config
            );

        expect(candidates).toHaveLength(2);

        queueMovieDetails(200, "Correct Movie");

        const selected =
            await correctionService.selectMetadataCandidate(
                mediaId,
                200,
                config
            );

        expect(selected.title).toBe("Correct Movie");
        expect(selected.externalId).toBe(200);

        expect(
            correctionRepository.getMetadataSelection(mediaId)
        ).toEqual({
            provider: "tmdb",
            externalId: "200"
        });

        // A refresh must use the selected identifier
        fetchMock.mockClear();

        queueMovieDetails(200, "Correct Movie");

        const refreshed = await enricher.enrichMedia(
            mediaId,
            config,
            {
                forceRefresh: true
            }
        );

        expect(refreshed?.externalId).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        expect(
            String(fetchMock.mock.calls[0]?.[0])
        ).toContain("/movie/200");

        correctionService.resetMetadataSelection(mediaId);

        expect(
            correctionRepository.getMetadataSelection(mediaId)
        ).toBeNull();

        expect(
            metadataRepository.getCachedMetadata(mediaId)
        ).toBeNull();
    });

    it("should preserve manual corrections after refreshing metadata", async () => {
        const mediaId = createMovie();

        queueMovieDetails(200, "Correct Movie");

        await correctionService.selectMetadataCandidate(
            mediaId,
            200,
            config
        );

        correctionService.correctMetadata(mediaId, {
            title: "Custom Title",
            overview: "Custom description",
            genres: ["Drama", "Adventure"]
        });

        queueMovieDetails(
            200,
            "New External Title",
            "New external description"
        );

        await enricher.enrichMedia(
            mediaId,
            config,
            {
                forceRefresh: true
            }
        );

        const effective =
            correctionService.getEffectiveMetadata(mediaId);

        expect(effective.title).toBe("Custom Title");

        expect(effective.overview).toBe(
            "Custom description"
        );

        expect(effective.genres).toEqual([
            "Drama",
            "Adventure"
        ]);

        const reset =
            correctionService.resetMetadataOverrides(mediaId);

        expect(reset.title).toBe("New External Title");

        expect(reset.overview).toBe(
            "New external description"
        );
    });

    it("should preserve the previous selection when a new selection fails", async () => {
        const mediaId = createMovie();

        queueMovieDetails(200, "Correct Movie");

        await correctionService.selectMetadataCandidate(
            mediaId,
            200,
            config
        );

        fetchMock.mockResolvedValueOnce(
            new Response(null, {
                status: 404
            })
        );

        await expect(
            correctionService.selectMetadataCandidate(
                mediaId,
                999,
                config
            )
        ).rejects.toMatchObject({
            status: 404
        });

        const effective =
            correctionService.getEffectiveMetadata(mediaId);

        expect(effective.externalId).toBe(200);
        expect(effective.title).toBe("Correct Movie");
    });

    it("should use the selected series and corrected episode numbers", async () => {
        const seriesId = mediaRepository.createMedia({
            type: "series",
            title: "Incorrect Series"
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

        metadataRepository.saveCachedMetadata(
            episodeId,
            {
                provider: "tmdb",
                externalId: 999,
                type: "episode",
                title: "Incorrect Episode",
                overview: null,
                releaseDate: null,
                runtimeMinutes: null,
                posterUrl: null,
                backdropUrl: null,
                genres: [],
                cast: []
            },
            "en-US"
        );

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                id: 20,
                name: "Correct Series"
            })
        );

        await correctionService.selectMetadataCandidate(
            seriesId,
            20,
            config
        );

        expect(
            metadataRepository.getCachedMetadata(episodeId)
        ).toBeNull();

        correctionService.correctMetadata(seasonId, {
            sequenceNumber: 3
        });

        correctionService.correctMetadata(episodeId, {
            sequenceNumber: 2
        });

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                id: 33,
                name: "Correct Episode"
            })
        );

        const result = await enricher.enrichMedia(
            episodeId,
            config
        );

        expect(result?.title).toBe("Correct Episode");

        expect(
            String(fetchMock.mock.calls.at(-1)?.[0])
        ).toContain("/tv/20/season/3/episode/2");
    });

    it("should allow an album to be selected manually", async () => {
        const albumId = mediaRepository.createMedia({
            type: "album",
            title: "Incorrect Album",
            artist: "Incorrect Artist"
        });

        const externalId =
            "12345678-1234-1234-1234-123456789012";

        const album = {
            id: externalId,
            title: "Correct Album",
            "first-release-date": "2020-01-01",
            "artist-credit": [
                {
                    name: "Correct Artist",
                    joinphrase: ""
                }
            ]
        };

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                "release-groups": [album]
            })
        );

        const candidates =
            await correctionService.searchMetadataCandidates(
                albumId,
                "Correct Album",
                undefined,
                "Correct Artist",
                config
            );

        expect(candidates).toHaveLength(1);

        fetchMock.mockResolvedValueOnce(
            jsonResponse(album)
        );

        fetchMock.mockResolvedValueOnce(
            new Response(null, {
                status: 404
            })
        );

        const result =
            await correctionService.selectMetadataCandidate(
                albumId,
                externalId,
                config
            );

        expect(result.title).toBe("Correct Album");
        expect(result.artist).toBe("Correct Artist");

        expect(
            correctionRepository.getMetadataSelection(albumId)
        ).toEqual({
            provider: "musicbrainz",
            externalId
        });
    });

    it("should validate manual corrections and delete them with the media", () => {
        const mediaId = createMovie();

        const result = correctionService.correctMetadata(
            mediaId,
            {
                title: "Offline Title"
            }
        );

        expect(result.title).toBe("Offline Title");

        expect(fetchMock).not.toHaveBeenCalled();

        expect(() =>
            correctionService.correctMetadata(mediaId, {
                runtimeMinutes: -20
            })
        ).toThrow();

        expect(
            correctionRepository.getMetadataOverrides(mediaId)
        ).toEqual({
            title: "Offline Title"
        });

        expect(mediaRepository.deleteMedia(mediaId)).toBe(true);

        expect(
            correctionRepository.getMetadataOverrides(mediaId)
        ).toEqual({});
    });
});