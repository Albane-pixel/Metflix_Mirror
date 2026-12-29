/**
 * Coordonne l'enrichissement des médias reconnus.
 * Récupère les métadonnées depuis les fournisseurs externes,
 * utilise le cache SQLite et conserve les données disponibles
 * lorsque les services externes sont inaccessibles.
 */

import { getMediaById } from "../db/mediaRepository.js";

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

// Retrieve metadata directly from an external provider
async function fetchExternalMetadata(
    media: Media,
    config: MetadataConfig
): Promise<ExternalMetadata | null> {
    switch (media.type) {
        case "movie": {
            const client = createTmdbClient(config);

            const externalId = await client.searchMovie(
                media.title,
                media.releaseYear
            );

            if (externalId === null) {
                return null;
            }

            return client.getMovieDetails(externalId);
        }

        case "series": {
            const client = createTmdbClient(config);

            const externalId = await client.searchSeries(
                media.title,
                media.releaseYear
            );

            if (externalId === null) {
                return null;
            }

            return client.getSeriesDetails(externalId);
        }

        case "season": {
            if (
                media.parentId === null ||
                media.sequenceNumber === null
            ) {
                return null;
            }

            const series = getMediaById(media.parentId);

            if (!series || series.type !== "series") {
                return null;
            }

            const client = createTmdbClient(config);

            const externalId = await client.searchSeries(
                series.title,
                series.releaseYear
            );

            if (externalId === null) {
                return null;
            }

            return client.getSeasonDetails(
                externalId,
                media.sequenceNumber
            );
        }

        case "episode": {
            if (
                media.parentId === null ||
                media.sequenceNumber === null
            ) {
                return null;
            }

            const season = getMediaById(media.parentId);

            if (
                !season ||
                season.type !== "season" ||
                season.parentId === null ||
                season.sequenceNumber === null
            ) {
                return null;
            }

            const series = getMediaById(season.parentId);

            if (!series || series.type !== "series") {
                return null;
            }

            const client = createTmdbClient(config);

            const externalId = await client.searchSeries(
                series.title,
                series.releaseYear
            );

            if (externalId === null) {
                return null;
            }

            return client.getEpisodeDetails(
                externalId,
                season.sequenceNumber,
                media.sequenceNumber
            );
        }

        case "album": {
            if (!media.artist) {
                return null;
            }

            const client = new MusicBrainzClient(
                config.musicBrainzContact
            );

            return client.searchAlbum(
                media.title,
                media.artist,
                media.releaseYear
            );
        }

        case "track":
            // Track metadata is already extracted from audio tags
            return null;

        default:
            return null;
    }
}

// Retrieve metadata using the local cache when possible
export async function enrichMedia(
    mediaId: number,
    config: MetadataConfig = getMetadataConfig(),
    options: EnrichmentOptions = {}
): Promise<ExternalMetadata | null> {
    const media = getMediaById(mediaId);

    if (!media) {
        throw new Error("Media not found");
    }

    if (media.type === "track") {
        return null;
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

    // Reuse recent metadata without requesting the provider
    if (
        cached &&
        !options.forceRefresh &&
        cached.language === language &&
        Date.now() - cached.fetchedAtMs < maxAge
    ) {
        return cached.metadata;
    }

    let metadata: ExternalMetadata | null;

    try {
        metadata = await fetchExternalMetadata(media, config);

    } catch (error) {
        // Preserve cached metadata when a provider is unavailable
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

            return cached.metadata;
        }

        throw error;
    }

    if (!metadata) {
        // Do not remove existing metadata after an unsuccessful search
        return cached?.metadata ?? null;
    }

    // Preserve an existing album cover during a temporary outage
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

    return metadata;
}