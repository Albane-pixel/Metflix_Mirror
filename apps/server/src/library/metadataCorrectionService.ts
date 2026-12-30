/**
 * Permet de corriger les métadonnées des médias.
 * Recherche plusieurs candidats externes, mémorise le résultat
 * choisi et applique les corrections manuelles en priorité.
 */

import { getMediaById } from "../db/mediaRepository.js";

import {
    getCachedMetadata,
    saveCachedMetadata
} from "../db/metadataRepository.js";

import {
    getMetadataSelection,
    clearMetadataSelection,
    getMetadataOverrides,
    saveMetadataOverrides,
    deleteMetadataOverrides
} from "../db/metadataCorrectionRepository.js";

import type {
    MetadataOverrides
} from "../db/metadataCorrectionRepository.js";

import {
    getMetadataConfig
} from "./enricher.js";

import type {
    ExternalMetadata,
    MetadataConfig
} from "./enricher.js";

import {
    TmdbClient
} from "./providers/tmdbClient.js";

import {
    MusicBrainzClient
} from "./providers/musicBrainzClient.js";

import {
    cacheMetadataArtwork
} from "./artworkCache.js";

export class MetadataCorrectionError extends Error {
    constructor(
        message: string,
        public readonly status = 400,
        public readonly field: string | null = null
    ) {
        super(message);
        this.name = "MetadataCorrectionError";
    }
}

function requireMedia(mediaId: number) {
    const media = getMediaById(mediaId);

    if (!media) {
        throw new MetadataCorrectionError(
            "Media not found",
            404
        );
    }

    return media;
}

function requiredText(
    value: unknown,
    field: string,
    maximumLength = 300
): string {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.trim().length > maximumLength
    ) {
        throw new MetadataCorrectionError(
            `Enter a valid ${field}`,
            400,
            field
        );
    }

    return value.trim();
}

function nullableText(
    value: unknown,
    field: string,
    maximumLength = 300
): string | null {
    return value === null
        ? null
        : requiredText(value, field, maximumLength);
}

function textList(
    value: unknown,
    field: string
): string[] {
    if (!Array.isArray(value) || value.length > 200) {
        throw new MetadataCorrectionError(
            `Enter a valid ${field} list`,
            400,
            field
        );
    }

    return [...new Set(
        value.map(item => requiredText(item, field))
    )];
}

function validReleaseDate(value: unknown): string | null {
    if (value === null) {
        return null;
    }

    const date = requiredText(
        value,
        "releaseDate",
        10
    );

    const match =
        /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(date);

    if (match) {
        const year = Number(match[1]);
        const month = Number(match[2] ?? "1");
        const day = Number(match[3] ?? "1");

        const parsed = new Date(
            Date.UTC(year, month - 1, day)
        );

        if (
            year >= 1000 &&
            parsed.getUTCFullYear() === year &&
            parsed.getUTCMonth() === month - 1 &&
            parsed.getUTCDate() === day
        ) {
            return date;
        }
    }

    throw new MetadataCorrectionError(
        "Use YYYY, YYYY-MM or YYYY-MM-DD",
        400,
        "releaseDate"
    );
}

// Retrieve the effective metadata displayed to the user
export function getEffectiveMetadata(mediaId: number) {
    const media = requireMedia(mediaId);

    const cached = getCachedMetadata(mediaId)?.metadata;

    const overrides = getMetadataOverrides(mediaId);

    const fields = {
        title: cached?.title ?? media.title,

        artist: cached?.provider === "musicbrainz"
            ? cached.artist
            : media.artist,

        overview: cached?.overview ?? null,

        releaseDate:
            cached?.releaseDate ??
            (media.releaseYear === null
                ? null
                : String(media.releaseYear)),

        runtimeMinutes: cached?.runtimeMinutes ?? null,

        genres: cached?.genres ?? [],
        cast: cached?.cast ?? [],

        sequenceNumber: media.sequenceNumber,

        ...overrides
    };

    return {
        mediaId,
        type: media.type,

        provider: cached?.provider ?? null,
        externalId: cached?.externalId ?? null,

        posterUrl: cached?.posterUrl ?? null,
        backdropUrl: cached?.backdropUrl ?? null,

        ...fields,

        releaseYear: fields.releaseDate
            ? Number(fields.releaseDate.slice(0, 4))
            : null,

        selection: getMetadataSelection(mediaId),

        overriddenFields: Object.keys(overrides)
    };
}

// Search for multiple external metadata candidates
export async function searchMetadataCandidates(
    mediaId: number,
    query: unknown,
    year: unknown = undefined,
    artist: unknown = undefined,
    config: MetadataConfig = getMetadataConfig()
) {
    const media = requireMedia(mediaId);

    const title = requiredText(
        query ?? media.title,
        "query"
    );

    let releaseYear: number | null = null;

    if (year !== undefined && year !== null && year !== "") {
        if (
            (typeof year !== "number" &&
                typeof year !== "string") ||
            !/^\d{4}$/.test(String(year)) ||
            Number(year) < 1000
        ) {
            throw new MetadataCorrectionError(
                "Enter a four-digit year",
                400,
                "year"
            );
        }

        releaseYear = Number(year);
    }

    if (media.type === "movie" || media.type === "series") {
        const client = new TmdbClient(
            config.tmdbAccessToken,
            config.tmdbLanguage
        );

        return client.searchCandidates(
            media.type,
            title,
            releaseYear
        );
    }

    if (media.type === "album") {
        const artistName =
            artist === undefined ||
            artist === null ||
            artist === ""
                ? null
                : requiredText(artist, "artist");

        const client = new MusicBrainzClient(
            config.musicBrainzContact
        );

        return client.searchAlbumCandidates(
            title,
            artistName,
            releaseYear
        );
    }

    throw new MetadataCorrectionError(
        "Select the parent series or album for this media type",
        400,
        "type"
    );
}

// Select a specific external metadata result
export async function selectMetadataCandidate(
    mediaId: number,
    externalId: unknown,
    config: MetadataConfig = getMetadataConfig()
) {
    const media = requireMedia(mediaId);

    let metadata: ExternalMetadata;

    if (media.type === "movie" || media.type === "series") {
        const id =
            typeof externalId === "number" ||
            typeof externalId === "string"
                ? String(externalId)
                : "";

        const numericId = Number(id);

        if (
            !/^[1-9]\d*$/.test(id) ||
            !Number.isSafeInteger(numericId)
        ) {
            throw new MetadataCorrectionError(
                "Enter a valid TMDB identifier",
                400,
                "externalId"
            );
        }

        const client = new TmdbClient(
            config.tmdbAccessToken,
            config.tmdbLanguage
        );

        metadata = media.type === "movie"
            ? await client.getMovieDetails(numericId)
            : await client.getSeriesDetails(numericId);

        if (metadata.externalId !== numericId) {
            throw new MetadataCorrectionError(
                "Unexpected external media identifier",
                502
            );
        }

    } else if (media.type === "album") {
        if (
            typeof externalId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
                .test(externalId)
        ) {
            throw new MetadataCorrectionError(
                "Enter a valid MusicBrainz identifier",
                400,
                "externalId"
            );
        }

        const client = new MusicBrainzClient(
            config.musicBrainzContact
        );

        metadata = await client.getAlbumDetails(
            externalId.toLowerCase()
        );

    } else {
        throw new MetadataCorrectionError(
            "Select the parent series or album for this media type",
            400,
            "type"
        );
    }

    saveCachedMetadata(
        mediaId,
        metadata,
        metadata.provider === "tmdb"
            ? config.tmdbLanguage
            : null,
        Date.now(),
        true
    );

    await cacheMetadataArtwork(mediaId, metadata);

    return getEffectiveMetadata(mediaId);
}

// Apply manual field corrections
export function correctMetadata(
    mediaId: number,
    input: unknown
) {
    const media = requireMedia(mediaId);

    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).length === 0
    ) {
        throw new MetadataCorrectionError(
            "Provide at least one metadata correction"
        );
    }

    const patch: MetadataOverrides = {};

    for (const [field, value] of Object.entries(input)) {
        switch (field) {
            case "title":
                patch.title = requiredText(value, field);
                break;

            case "artist":
                patch.artist = nullableText(value, field);
                break;

            case "overview":
                patch.overview = nullableText(
                    value,
                    field,
                    10000
                );
                break;

            case "releaseDate":
                patch.releaseDate = validReleaseDate(value);
                break;

            case "runtimeMinutes":
                if (
                    value !== null &&
                    (
                        typeof value !== "number" ||
                        !Number.isSafeInteger(value) ||
                        value <= 0
                    )
                ) {
                    throw new MetadataCorrectionError(
                        "Enter a positive duration in minutes",
                        400,
                        field
                    );
                }

                patch.runtimeMinutes = value;
                break;

            case "genres":
                patch.genres = textList(value, field);
                break;

            case "cast":
                patch.cast = textList(value, field);
                break;

            case "sequenceNumber": {
                const supported =
                    media.type === "season" ||
                    media.type === "episode" ||
                    media.type === "track";

                const minimum = media.type === "season" ? 0 : 1;

                if (
                    !supported ||
                    typeof value !== "number" ||
                    !Number.isSafeInteger(value) ||
                    value < minimum
                ) {
                    throw new MetadataCorrectionError(
                        "Enter a valid season, episode or track number",
                        400,
                        field
                    );
                }

                patch.sequenceNumber = value;
                break;
            }

            default:
                throw new MetadataCorrectionError(
                    `Field ${field} cannot be modified`,
                    400,
                    field
                );
        }
    }

    saveMetadataOverrides(mediaId, {
        ...getMetadataOverrides(mediaId),
        ...patch
    });

    return getEffectiveMetadata(mediaId);
}

// Remove manual field corrections
export function resetMetadataOverrides(mediaId: number) {
    requireMedia(mediaId);

    deleteMetadataOverrides(mediaId);

    return getEffectiveMetadata(mediaId);
}

// Return to automatic external metadata recognition
export function resetMetadataSelection(mediaId: number) {
    requireMedia(mediaId);

    clearMetadataSelection(mediaId);

    return getEffectiveMetadata(mediaId);
}