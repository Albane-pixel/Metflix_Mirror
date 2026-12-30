/**
 * Recherche les médias déjà reconnus dans la base de données
 * afin d'éviter la création de doublons lors de la reconnaissance.
 */

import { getDatabase } from "./database.js";

export function findMovieId(
    title: string,
    releaseYear: number
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'movie'
          AND title COLLATE NOCASE = ?
          AND release_year = ?
        ORDER BY id
        LIMIT 1
    `).get(title, releaseYear);

    return typeof row?.id === "number" ? row.id : null;
}

export function findSeriesId(
    title: string,
    releaseYear: number | null
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'series'
          AND title COLLATE NOCASE = ?
          AND release_year IS ?
        ORDER BY id
        LIMIT 1
    `).get(title, releaseYear);

    return typeof row?.id === "number" ? row.id : null;
}

export function findSeasonId(
    seriesId: number,
    seasonNumber: number
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'season'
          AND parent_id = ?
          AND sequence_number = ?
        ORDER BY id
        LIMIT 1
    `).get(seriesId, seasonNumber);

    return typeof row?.id === "number" ? row.id : null;
}

export function findEpisodeId(
    seasonId: number,
    episodeNumber: number
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'episode'
          AND parent_id = ?
          AND sequence_number = ?
        ORDER BY id
        LIMIT 1
    `).get(seasonId, episodeNumber);

    return typeof row?.id === "number" ? row.id : null;
}

export function findAlbumId(
    title: string,
    artist: string,
    releaseYear: number | null
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'album'
          AND title COLLATE NOCASE = ?
          AND artist COLLATE NOCASE = ?
          AND release_year IS ?
        ORDER BY id
        LIMIT 1
    `).get(title, artist, releaseYear);

    return typeof row?.id === "number" ? row.id : null;
}

export function findTrackId(
    albumId: number,
    title: string,
    artist: string,
    trackNumber: number
): number | null {
    const row = getDatabase().prepare(`
        SELECT id
        FROM media_items
        WHERE type = 'track'
          AND parent_id = ?
          AND title COLLATE NOCASE = ?
          AND artist COLLATE NOCASE = ?
          AND sequence_number = ?
        ORDER BY id
        LIMIT 1
    `).get(albumId, title, artist, trackNumber);

    return typeof row?.id === "number" ? row.id : null;
}