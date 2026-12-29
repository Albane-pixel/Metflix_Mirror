/**
 * Coordonne l'enrichissement des médias reconnus.
 * Sélectionne le fournisseur externe adapté au type de média
 * et récupère les métadonnées correspondantes.
 */

import { getMediaById } from "../db/mediaRepository.js";

import { TmdbClient } from "./providers/tmdbClient.js";
import type { TmdbMetadata } from "./providers/tmdbClient.js";

import { MusicBrainzClient } from "./providers/musicBrainzClient.js";
import type {
    MusicBrainzMetadata
} from "./providers/musicBrainzClient.js";

export type ExternalMetadata =
    | TmdbMetadata
    | MusicBrainzMetadata;

export interface MetadataConfig {
    tmdbAccessToken: string;
    tmdbLanguage: string;
    musicBrainzContact: string;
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

// Retrieve external metadata for an existing media item
export async function enrichMedia(
    mediaId: number,
    config: MetadataConfig = getMetadataConfig()
): Promise<ExternalMetadata | null> {
    const media = getMediaById(mediaId);

    if (!media) {
        throw new Error("Media not found");
    }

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