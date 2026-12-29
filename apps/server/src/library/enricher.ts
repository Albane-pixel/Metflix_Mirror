/**
 * Coordonne l'enrichissement des médias reconnus.
 * Récupère les métadonnées depuis les fournisseurs externes,
 * utilise le cache SQLite et conserve les données disponibles
 * lorsque les services externes sont inaccessibles.
 */

import { getMediaById } from "../db/mediaRepository.js";

import {
    getMetadataSelection,
    getMetadataOverrides
} from "../db/metadataCorrectionRepository.js";

import {
    getCachedMetadata,
    saveCachedMetadata
} from "../db/metadataRepository.js";

import {
    TmdbClient,
    TmdbError
} from "./providers/tmdbClient.js";

import type {
    TmdbMetadata
} from "./providers/tmdbClient.js";

import {
    MusicBrainzClient,
    MusicBrainzError
} from "./providers/musicBrainzClient.js";

import type {
    MusicBrainzMetadata
} from "./providers/musicBrainzClient.js";

import {
    cacheMetadataArtwork
} from "./artworkCache.js";

const METADATA_CACHE_DURATION =
    7 * 24 * 60 * 60 * 1000;

export type ExternalMetadata =
    | TmdbMetadata
    | MusicBrainzMetadata;

type Media = NonNullable<
    ReturnType<typeof getMediaById>
>;

export interface MetadataConfig {
    tmdbAccessToken: string;
    tmdbLanguage: string;
    musicBrainzContact: string;
}

export interface EnrichmentOptions {
    forceRefresh?: boolean;
    maxAgeMs?: number;
    allowExternalRequests?: boolean;
}

export function getMetadataConfig(): MetadataConfig {
    return {
        tmdbAccessToken:
            process.env.TMDB_ACCESS_TOKEN?.trim() ?? "",

        tmdbLanguage:
            process.env.TMDB_LANGUAGE?.trim() || "en-US",

        musicBrainzContact:
            process.env.MUSICBRAINZ_CONTACT?.trim() ?? ""
    };
}

function createTmdbClient(
    config: MetadataConfig
): TmdbClient {
    return new TmdbClient(
        config.tmdbAccessToken,
        config.tmdbLanguage
    );
}

// Resolve the manually selected series or use automatic recognition
async function getSeriesExternalId(
    series: Media,
    client: TmdbClient
): Promise<number | null> {
    const selection = getMetadataSelection(series.id);

    if (selection?.provider === "tmdb") {
        return Number(selection.externalId);
    }

    return client.searchSeries(
        series.title,
        series.releaseYear
    );
}

// Capture the identity used during an asynchronous enrichment
function getEnrichmentContext(mediaId: number): string {
    const context: unknown[] = [];

    let media = getMediaById(mediaId);

    for (let level = 0; media && level < 3; level++) {
        const overrides = getMetadataOverrides(media.id);

        context.push({
            id: media.id,
            title: media.title,
            artist: media.artist,
            releaseYear: media.releaseYear,
            selection: getMetadataSelection(media.id),
            sequenceNumber:
                overrides.sequenceNumber ?? media.sequenceNumber
        });

        media = media.parentId === null
            ? null
            : getMediaById(media.parentId);
    }

    return JSON.stringify(context);
}

// Retrieve metadata directly from an external provider
async function fetchExternalMetadata(
    media: Media,
    config: MetadataConfig
): Promise<ExternalMetadata | null> {
    const selection = getMetadataSelection(media.id);

    const sequenceNumber =
        getMetadataOverrides(media.id).sequenceNumber ??
        media.sequenceNumber;

    switch (media.type) {
        case "movie": {
            const client = createTmdbClient(config);

            const externalId = selection?.provider === "tmdb"
                ? Number(selection.externalId)
                : await client.searchMovie(
                    media.title,
                    media.releaseYear
                );

            return externalId === null
                ? null
                : client.getMovieDetails(externalId);
        }

        case "series": {
            const client = createTmdbClient(config);

            const externalId = await getSeriesExternalId(
                media,
                client
            );

            return externalId === null
                ? null
                : client.getSeriesDetails(externalId);
        }

        case "season": {
            if (
                media.parentId === null ||
                sequenceNumber === null
            ) {
                return null;
            }

            const series = getMediaById(media.parentId);

            if (!series || series.type !== "series") {
                return null;
            }

            const client = createTmdbClient(config);

            const externalId = await getSeriesExternalId(
                series,
                client
            );

            return externalId === null
                ? null
                : client.getSeasonDetails(
                    externalId,
                    sequenceNumber
                );
        }

        case "episode": {
            if (
                media.parentId === null ||
                sequenceNumber === null
            ) {
                return null;
            }

            const season = getMediaById(media.parentId);

            if (
                !season ||
                season.type !== "season" ||
                season.parentId === null
            ) {
                return null;
            }

            const seasonNumber =
                getMetadataOverrides(season.id).sequenceNumber ??
                season.sequenceNumber;

            if (seasonNumber === null) {
                return null;
            }

            const series = getMediaById(season.parentId);

            if (!series || series.type !== "series") {
                return null;
            }

            const client = createTmdbClient(config);

            const externalId = await getSeriesExternalId(
                series,
                client
            );

            return externalId === null
                ? null
                : client.getEpisodeDetails(
                    externalId,
                    seasonNumber,
                    sequenceNumber
                );
        }

        case "album": {
            const client = new MusicBrainzClient(
                config.musicBrainzContact
            );

            if (selection?.provider === "musicbrainz") {
                return client.getAlbumDetails(
                    selection.externalId
                );
            }

            if (!media.artist) {
                return null;
            }

            return client.searchAlbum(
                media.title,
                media.artist,
                media.releaseYear
            );
        }

        default:
            return null;
    }
}

export interface EnrichmentResult {
    status:
        | "enriched"
        | "cached"
        | "stale"
        | "not_found"
        | "skipped"
        | "superseded"
        | "deferred";

    metadata: ExternalMetadata | null;

    providerError?: {
        status: number | null;
    };
}

// Enrich metadata and return the processing status
export async function enrichMediaWithResult(
    mediaId: number,
    config: MetadataConfig = getMetadataConfig(),
    options: EnrichmentOptions = {}
): Promise<EnrichmentResult> {
    const media = getMediaById(mediaId);

    if (!media) {
        throw new Error("Media not found");
    }

    if (media.type === "track") {
        return {
            status: "skipped",
            metadata: null
        };
    }

    const cached = getCachedMetadata(mediaId);

    const language = media.type === "album"
        ? null
        : config.tmdbLanguage;

    const maxAge =
        options.maxAgeMs ?? METADATA_CACHE_DURATION;

    if (!Number.isFinite(maxAge) || maxAge < 0) {
        throw new Error("Invalid metadata cache duration");
    }

    if (
        cached &&
        !options.forceRefresh &&
        cached.language === language &&
        Date.now() - cached.fetchedAtMs < maxAge
    ) {
        return {
            status: "cached",
            metadata: cached.metadata
        };
    }

    // Stop sending requests to an unavailable provider
    if (options.allowExternalRequests === false) {
        return {
            status: cached ? "stale" : "deferred",
            metadata: cached?.metadata ?? null
        };
    }

    const context = getEnrichmentContext(mediaId);

    let metadata: ExternalMetadata | null;

    try {
        metadata = await fetchExternalMetadata(media, config);

    } catch (error) {
        if (context !== getEnrichmentContext(mediaId)) {
            return {
                status: "superseded",
                metadata:
                    getCachedMetadata(mediaId)?.metadata ?? null
            };
        }

        if (
            cached &&
            (
                error instanceof TmdbError ||
                error instanceof MusicBrainzError
            )
        ) {
            console.warn(
                `Using cached metadata for media ${mediaId}`
            );

            return {
                status: "stale",
                metadata: cached.metadata,
                providerError: {
                    status: error.status
                }
            };
        }

        throw error;
    }

    if (context !== getEnrichmentContext(mediaId)) {
        return {
            status: "superseded",
            metadata:
                getCachedMetadata(mediaId)?.metadata ?? null
        };
    }

    if (!metadata) {
        return {
            status: cached ? "stale" : "not_found",
            metadata: cached?.metadata ?? null
        };
    }

    // Preserve cached album artwork during a temporary outage
    if (
        metadata.provider === "musicbrainz" &&
        metadata.coverArtStatus === "unavailable" &&
        cached?.metadata.provider === "musicbrainz" &&
        cached.metadata.externalId === metadata.externalId &&
        cached.metadata.posterUrl
    ) {
        metadata = {
            ...metadata,
            posterUrl: cached.metadata.posterUrl,
            coverArtStatus: cached.metadata.coverArtStatus
        };
    }

    saveCachedMetadata(
        mediaId,
        metadata,
        language
    );

    await cacheMetadataArtwork(
        mediaId,
        metadata,
        options.forceRefresh ?? false
    );

    return {
        status: "enriched",
        metadata
    };
}

// Preserve the existing enrichment API
export async function enrichMedia(
    mediaId: number,
    config: MetadataConfig = getMetadataConfig(),
    options: EnrichmentOptions = {}
): Promise<ExternalMetadata | null> {
    const result = await enrichMediaWithResult(
        mediaId,
        config,
        options
    );

    return result.metadata;
}
