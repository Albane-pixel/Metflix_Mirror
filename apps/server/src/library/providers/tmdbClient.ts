/**
 * Gère la communication avec l'API TMDB.
 * Recherche les films et séries et récupère leurs métadonnées,
 * ainsi que celles des saisons et épisodes.
 */

import { requestWithRetry } from "./metadataHttpClient.js";

const TMDB_API_URL = "https://api.themoviedb.org/3";
const TMDB_IMAGE_URL = "https://image.tmdb.org/t/p";

type TmdbMediaType =
    | "movie"
    | "series"
    | "season"
    | "episode";

export interface TmdbMetadata {
    provider: "tmdb";
    externalId: number;
    type: TmdbMediaType;
    title: string;
    overview: string | null;
    releaseDate: string | null;
    runtimeMinutes: number | null;
    posterUrl: string | null;
    backdropUrl: string | null;
    genres: string[];
    cast: string[];
}

export interface TmdbCandidate {
    provider: "tmdb";
    externalId: number;
    type: "movie" | "series";
    title: string;
    releaseDate: string | null;
    posterUrl: string | null;
}

interface TmdbSearchResult {
    id: number;
    title?: string;
    original_title?: string;
    name?: string;
    original_name?: string;
    release_date?: string;
    first_air_date?: string;
    poster_path?: string | null;
}

interface TmdbSearchResponse {
    results: TmdbSearchResult[];
}

interface TmdbDetailsResponse {
    id: number;
    title?: string;
    name?: string;
    overview?: string | null;
    release_date?: string;
    first_air_date?: string;
    air_date?: string;
    runtime?: number | null;
    episode_run_time?: number[];
    poster_path?: string | null;
    backdrop_path?: string | null;
    still_path?: string | null;

    genres?: {
        id: number;
        name: string;
    }[];

    credits?: {
        cast?: {
            name: string;
        }[];
    };
}

export class TmdbError extends Error {
    constructor(
        message: string,
        public readonly status: number | null = null
    ) {
        super(message);
        this.name = "TmdbError";
    }
}

function cleanText(value: unknown): string | null {
    if (typeof value !== "string") {
        return null;
    }

    return value.trim() || null;
}

function normalizeTitle(value: unknown): string {
    return (cleanText(value) ?? "")
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

function imageUrl(
    path: string | null | undefined,
    size: string
): string | null {
    if (!path || !/^\/[a-zA-Z0-9._-]+$/.test(path)) {
        return null;
    }

    return `${TMDB_IMAGE_URL}/${size}${path}`;
}

function positiveNumber(value: unknown): number | null {
    return typeof value === "number" &&
        Number.isFinite(value) &&
        value > 0
        ? value
        : null;
}

export class TmdbClient {
    private readonly token: string;

    constructor(
        token: string,
        private readonly language = "en-US"
    ) {
        this.token = token.trim();

        if (!this.token) {
            throw new TmdbError("TMDB access token is missing");
        }
    }

    // Send an authenticated request to TMDB
    private async request<T>(
        path: string,
        parameters: Record<string, string> = {}
    ): Promise<T> {
        const url = new URL(`${TMDB_API_URL}${path}`);

        url.searchParams.set("language", this.language);

        for (const [key, value] of Object.entries(parameters)) {
            url.searchParams.set(key, value);
        }

        let response: Response;

        try {
            response = await requestWithRetry(() => fetch(url, {
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    Accept: "application/json"
                },
                signal: AbortSignal.timeout(10000),
                redirect: "error"
            }));
        } catch {
            throw new TmdbError(
                "Unable to connect to TMDB"
            );
        }

        if (!response.ok) {
            throw new TmdbError(
                `TMDB request failed: HTTP ${response.status}`,
                response.status
            );
        }

        try {
            return await response.json() as T;
        } catch {
            throw new TmdbError("Invalid TMDB response");
        }
    }

    // Search for an unambiguous movie or series match
    private async search(
        type: "movie" | "tv",
        title: string,
        releaseYear: number | null
    ): Promise<number | null> {
        if (!title.trim()) {
            return null;
        }

        const parameters: Record<string, string> = {
            query: title,
            include_adult: "false"
        };

        if (releaseYear !== null) {
            const yearParameter = type === "movie"
                ? "primary_release_year"
                : "first_air_date_year";

            parameters[yearParameter] = String(releaseYear);
        }

        const response =
            await this.request<TmdbSearchResponse>(
                `/search/${type}`,
                parameters
            );

        if (!Array.isArray(response.results)) {
            throw new TmdbError("Invalid TMDB search response");
        }

        const expectedTitle = normalizeTitle(title);

        const matches = response.results.filter(result => {
            const titles = [
                result.title,
                result.original_title,
                result.name,
                result.original_name
            ];

            const titleMatches = titles.some(
                candidate =>
                    normalizeTitle(candidate) === expectedTitle
            );

            if (!titleMatches) {
                return false;
            }

            const releaseDate =
                result.release_date ??
                result.first_air_date;

            if (
                releaseYear !== null &&
                releaseDate?.slice(0, 4) !== String(releaseYear)
            ) {
                return false;
            }

            return Number.isSafeInteger(result.id) &&
                result.id > 0;
        });

        const uniqueIds = [...new Set(
            matches.map(result => result.id)
        )];

        // Avoid assigning metadata from the wrong media
        if (uniqueIds.length !== 1) {
            return null;
        }

        return uniqueIds[0] ?? null;
    }

    public async searchCandidates(
        type: "movie" | "series",
        title: string,
        releaseYear: number | null = null
    ): Promise<TmdbCandidate[]> {
        if (!title.trim()) {
            return [];
        }

        const parameters: Record<string, string> = {
            query: title,
            include_adult: "false"
        };

        if (releaseYear !== null) {
            parameters[type === "movie"
                ? "primary_release_year"
                : "first_air_date_year"
            ] = String(releaseYear);
        }

        const endpoint = type === "movie" ? "movie" : "tv";

        const result = await this.request<TmdbSearchResponse>(
            `/search/${endpoint}`,
            parameters
        );

        if (!Array.isArray(result.results)) {
            throw new TmdbError("Invalid TMDB search response");
        }

        const candidates = new Map<number, TmdbCandidate>();

        for (const item of result.results) {
            const candidateTitle =
                cleanText(item.title) ??
                cleanText(item.name);

            if (
                !candidateTitle ||
                !Number.isSafeInteger(item.id) ||
                item.id <= 0
            ) {
                continue;
            }

            candidates.set(item.id, {
                provider: "tmdb",
                externalId: item.id,
                type,
                title: candidateTitle,
                releaseDate:
                    cleanText(item.release_date) ??
                    cleanText(item.first_air_date),
                posterUrl: imageUrl(item.poster_path, "w500")
            });
        }

        return [...candidates.values()];
    }

    public async searchMovie(
        title: string,
        releaseYear: number | null = null
    ): Promise<number | null> {
        return this.search("movie", title, releaseYear);
    }

    public async searchSeries(
        title: string,
        releaseYear: number | null = null
    ): Promise<number | null> {
        return this.search("tv", title, releaseYear);
    }

    // Convert TMDB data into the Metflix metadata format
    private normalizeMetadata(
        data: TmdbDetailsResponse,
        type: TmdbMediaType
    ): TmdbMetadata {
        const title =
            cleanText(data.title) ??
            cleanText(data.name);

        if (
            !title ||
            !Number.isSafeInteger(data.id) ||
            data.id <= 0
        ) {
            throw new TmdbError("Invalid TMDB metadata");
        }

        return {
            provider: "tmdb",
            externalId: data.id,
            type,
            title,
            overview: cleanText(data.overview),

            releaseDate:
                cleanText(data.release_date) ??
                cleanText(data.first_air_date) ??
                cleanText(data.air_date),

            runtimeMinutes:
                positiveNumber(data.runtime) ??
                positiveNumber(data.episode_run_time?.[0]),

            posterUrl: imageUrl(
                data.poster_path,
                "w500"
            ),

            backdropUrl: imageUrl(
                data.backdrop_path ?? data.still_path,
                "w1280"
            ),

            genres: Array.isArray(data.genres)
                ? data.genres.map(genre => genre.name)
                : [],

            cast: Array.isArray(data.credits?.cast)
                ? data.credits.cast.map(actor => actor.name)
                : []
        };
    }

    private async getDetails(
        path: string,
        type: TmdbMediaType
    ): Promise<TmdbMetadata> {
        const data =
            await this.request<TmdbDetailsResponse>(
                path,
                {
                    append_to_response: "credits"
                }
            );

        return this.normalizeMetadata(data, type);
    }

    public async getMovieDetails(
        movieId: number
    ): Promise<TmdbMetadata> {
        return this.getDetails(
            `/movie/${movieId}`,
            "movie"
        );
    }

    public async getSeriesDetails(
        seriesId: number
    ): Promise<TmdbMetadata> {
        return this.getDetails(
            `/tv/${seriesId}`,
            "series"
        );
    }

    public async getSeasonDetails(
        seriesId: number,
        seasonNumber: number
    ): Promise<TmdbMetadata> {
        return this.getDetails(
            `/tv/${seriesId}/season/${seasonNumber}`,
            "season"
        );
    }

    public async getEpisodeDetails(
        seriesId: number,
        seasonNumber: number,
        episodeNumber: number
    ): Promise<TmdbMetadata> {
        return this.getDetails(
            `/tv/${seriesId}/season/${seasonNumber}/episode/${episodeNumber}`,
            "episode"
        );
    }
}