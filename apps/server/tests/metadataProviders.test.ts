/**
 * Vérifie le fonctionnement des clients de métadonnées
 * sans effectuer de véritables requêtes vers les API externes.
 */

import {
    describe,
    it,
    expect,
    afterEach,
    vi
} from "vitest";

import {
    TmdbClient
} from "../src/library/providers/tmdbClient.js";

import {
    MusicBrainzClient
} from "../src/library/providers/musicBrainzClient.js";

function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify(data), {
        status: 200,
        headers: {
            "Content-Type": "application/json"
        }
    });
}

describe("Metadata providers", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("should retrieve and normalize movie metadata", async () => {
        const fetchMock = vi.fn<typeof fetch>();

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
                overview: "Test description",
                release_date: "2020-01-01",
                runtime: 120,
                poster_path: "/poster.jpg",
                backdrop_path: "/backdrop.jpg",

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

        vi.stubGlobal("fetch", fetchMock);

        const client = new TmdbClient("test-token");

        const movieId = await client.searchMovie(
            "Test Movie",
            2020
        );

        expect(movieId).toBe(100);

        const metadata = await client.getMovieDetails(100);

        expect(metadata).toMatchObject({
            provider: "tmdb",
            externalId: 100,
            type: "movie",
            title: "Test Movie",
            runtimeMinutes: 120,
            posterUrl: "https://image.tmdb.org/t/p/w500/poster.jpg",
            genres: ["Drama"],
            cast: ["Test Actor"]
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("should reject ambiguous movie matches", async () => {
        const fetchMock = vi.fn<typeof fetch>();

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

        vi.stubGlobal("fetch", fetchMock);

        const client = new TmdbClient("test-token");

        const result = await client.searchMovie(
            "Test Movie"
        );

        expect(result).toBeNull();
    });

    it("should retrieve album metadata and cover art", async () => {
        const albumId =
            "12345678-1234-1234-1234-123456789012";

        const fetchMock = vi.fn<typeof fetch>();

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                "release-groups": [
                    {
                        id: albumId,
                        title: "Test Album",
                        "first-release-date": "2020-01-01",

                        "artist-credit": [
                            {
                                name: "Test Artist",
                                joinphrase: ""
                            }
                        ]
                    }
                ]
            })
        );

        fetchMock.mockResolvedValueOnce(
            new Response(null, {
                status: 307
            })
        );

        vi.stubGlobal("fetch", fetchMock);

        const client = new MusicBrainzClient(
            "https://example.com/metflix"
        );

        const result = await client.searchAlbum(
            "Test Album",
            "Test Artist",
            2020
        );

        expect(result).toMatchObject({
            provider: "musicbrainz",
            externalId: albumId,
            type: "album",
            title: "Test Album",
            artist: "Test Artist",
            releaseDate: "2020-01-01",
            coverArtStatus: "available",
            posterUrl:
                `https://coverartarchive.org/release-group/${albumId}/front`
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});