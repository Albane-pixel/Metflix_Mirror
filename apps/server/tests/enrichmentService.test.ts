/**
 * Vérifie l'enrichissement automatique après reconnaissance.
 * Teste le cache, les erreurs isolées, l'indisponibilité des
 * fournisseurs et la hiérarchie des séries.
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
    mkdir,
    writeFile,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    createTaggedWave
} from "./fixtures/audioFixture.js";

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

const movies = [
    {
        id: 100,
        title: "Inception",
        release_date: "2010-01-01"
    },
    {
        id: 200,
        title: "Interstellar",
        release_date: "2014-01-01"
    }
];

function movieResponse(
    input: Parameters<typeof fetch>[0]
): Response {
    const url = new URL(String(input));

    if (url.pathname === "/3/search/movie") {
        const title = url.searchParams.get("query");

        return jsonResponse({
            results: movies.filter(
                movie => movie.title === title
            )
        });
    }

    const movie = movies.find(item =>
        url.pathname === `/3/movie/${item.id}`
    );

    if (!movie) {
        return new Response(null, {
            status: 404
        });
    }

    return jsonResponse({
        ...movie,
        overview: "Test description",
        runtime: 120
    });
}

describe("Automatic metadata enrichment", () => {
    let temporaryDirectory: string;
    let mediaDirectory: string;

    let database: typeof import(
        "../src/db/database.js"
    );

    let sources: typeof import(
        "../src/library/sources.js"
    );

    let scanner: typeof import(
        "../src/library/scanner.js"
    );

    let recognition: typeof import(
        "../src/library/recognitionService.js"
    );

    let enrichment: typeof import(
        "../src/library/enrichmentService.js"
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
            join(tmpdir(), "metflix-enrichment-")
        );

        mediaDirectory = join(
            temporaryDirectory,
            "media"
        );

        await mkdir(mediaDirectory);

        vi.stubEnv(
            "DATABASE_PATH",
            join(temporaryDirectory, "test.db")
        );

        fetchMock = createFetchMock();

        vi.stubGlobal("fetch", fetchMock);

        database = await import(
            "../src/db/database.js"
        );

        sources = await import(
            "../src/library/sources.js"
        );

        scanner = await import(
            "../src/library/scanner.js"
        );

        recognition = await import(
            "../src/library/recognitionService.js"
        );

        enrichment = await import(
            "../src/library/enrichmentService.js"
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

    async function prepareSource(
        fileNames: string[],
        includeAlbum = false
    ): Promise<number> {
        for (const name of fileNames) {
            await writeFile(
                join(mediaDirectory, name),
                ""
            );
        }

        if (includeAlbum) {
            await writeFile(
                join(mediaDirectory, "Test Track.wav"),
                createTaggedWave({
                    title: "Test Track",
                    album: "Test Album",
                    artist: "Test Artist",
                    trackNumber: 1
                })
            );
        }

        const source = await sources.addLocalSource(
            "Test Media",
            mediaDirectory
        );

        await scanner.scanSource(source.id);

        await recognition.recognizeSourceMedia(
            source.id
        );

        return source.id;
    }

    it("should enrich recognized movies and reuse cached metadata", async () => {
        const sourceId = await prepareSource([
            "Inception.2010.mkv",
            "Interstellar.2014.mkv"
        ]);

        fetchMock.mockImplementation(
            async input => movieResponse(input)
        );

        const first =
            await enrichment.enrichSourceMedia(
                sourceId,
                config
            );

        expect(first.status).toBe("completed");
        expect(first.total).toBe(2);
        expect(first.enriched).toBe(2);
        expect(first.failed).toBe(0);
        expect(fetchMock).toHaveBeenCalledTimes(4);

        fetchMock.mockClear();

        const second =
            await enrichment.enrichSourceMedia(
                sourceId,
                config
            );

        expect(second.cached).toBe(2);
        expect(second.enriched).toBe(0);

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("should continue enrichment after an individual media error", async () => {
        const sourceId = await prepareSource([
            "Inception.2010.mkv",
            "Interstellar.2014.mkv"
        ]);

        fetchMock.mockImplementation(async input => {
            const url = new URL(String(input));

            if (
                url.pathname === "/3/search/movie" &&
                url.searchParams.get("query") === "Inception"
            ) {
                return new Response(null, {
                    status: 404
                });
            }

            return movieResponse(input);
        });

        const result =
            await enrichment.enrichSourceMedia(
                sourceId,
                config
            );

        expect(result.status).toBe("partial");
        expect(result.enriched).toBe(1);
        expect(result.failed).toBe(1);
        expect(result.deferred).toBe(0);

        expect(result.issues[0]).toMatchObject({
            provider: "tmdb",
            code: "PROVIDER_ERROR",
            httpStatus: 404
        });
    });

    it("should suspend an unavailable provider without blocking another provider", async () => {
        const sourceId = await prepareSource([
            "Inception.2010.mkv",
            "Interstellar.2014.mkv"
        ], true);

        fetchMock.mockImplementation(async input => {
            const url = new URL(String(input));

            if (url.hostname === "api.themoviedb.org") {
                return new Response(null, {
                    status: 503,
                    headers: {
                        "Retry-After": "60"
                    }
                });
            }

            if (url.hostname === "musicbrainz.org") {
                return jsonResponse({
                    "release-groups": [
                        {
                            id: "12345678-1234-1234-1234-123456789012",
                            title: "Test Album",
                            "artist-credit": [
                                {
                                    name: "Test Artist",
                                    joinphrase: ""
                                }
                            ]
                        }
                    ]
                });
            }

            return new Response(null, {
                status: 404
            });
        });

        const result =
            await enrichment.enrichSourceMedia(
                sourceId,
                config
            );

        expect(result.status).toBe("partial");
        expect(result.total).toBe(3);
        expect(result.failed).toBe(1);
        expect(result.deferred).toBe(1);
        expect(result.enriched).toBe(1);

        const tmdbCalls = fetchMock.mock.calls.filter(
            call => String(call[0]).includes(
                "api.themoviedb.org"
            )
        );

        expect(tmdbCalls).toHaveLength(1);
    });

    it("should enrich a series, season and episode", async () => {
        const sourceId = await prepareSource([
            "Test.Show.S01E01.mkv"
        ]);

        fetchMock.mockImplementation(async input => {
            const url = new URL(String(input));

            if (url.pathname === "/3/search/tv") {
                return jsonResponse({
                    results: [
                        {
                            id: 20,
                            name: "Test Show"
                        }
                    ]
                });
            }

            if (url.pathname === "/3/tv/20") {
                return jsonResponse({
                    id: 20,
                    name: "Test Show"
                });
            }

            if (url.pathname === "/3/tv/20/season/1") {
                return jsonResponse({
                    id: 21,
                    name: "Season 1"
                });
            }

            if (
                url.pathname ===
                "/3/tv/20/season/1/episode/1"
            ) {
                return jsonResponse({
                    id: 22,
                    name: "Episode 1"
                });
            }

            return new Response(null, {
                status: 404
            });
        });

        const result =
            await enrichment.enrichSourceMedia(
                sourceId,
                config
            );

        expect(result.status).toBe("completed");
        expect(result.total).toBe(3);
        expect(result.enriched).toBe(3);
        expect(result.failed).toBe(0);

        const detailRequests =
            fetchMock.mock.calls
                .map(call =>
                    new URL(String(call[0])).pathname
                )
                .filter(path =>
                    !path.includes("/search/")
                );

        expect(detailRequests).toEqual([
            "/3/tv/20",
            "/3/tv/20/season/1",
            "/3/tv/20/season/1/episode/1"
        ]);
    });
});