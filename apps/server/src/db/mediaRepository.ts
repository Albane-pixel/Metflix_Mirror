/**
 * Gère les médias reconnus dans la table media_items.
 * Stocke les informations relatives au contenu : titre, type,
 * année de sortie, artiste et relations entre les médias.
 * Ne gère pas les fichiers physiques contenant ces médias.
 */

import { getDatabase } from "./database.js";

export type MediaType =
    | "movie"
    | "series"
    | "season"
    | "episode"
    | "album"
    | "track";

export interface MediaInput {
    type: MediaType;
    title: string;
    releaseYear?: number;
    artist?: string;
    parentId?: number;
    sequenceNumber?: number;
}

export interface MediaItem {
    id: number;
    type: MediaType;
    title: string;
    releaseYear: number | null;
    artist: string | null;
    parentId: number | null;
    sequenceNumber: number | null;
    createdAt: string;
}

function mapMedia(row: Record<string, unknown>): MediaItem {
    return {
        id: Number(row.id),
        type: row.type as MediaType,
        title: String(row.title),
        releaseYear: row.release_year === null
            ? null : Number(row.release_year),
        artist: row.artist === null
            ? null : String(row.artist),
        parentId: row.parent_id === null
            ? null : Number(row.parent_id),
        sequenceNumber: row.sequence_number === null
            ? null : Number(row.sequence_number),
        createdAt: String(row.created_at)
    };
}

export function createMedia(media: MediaInput): number {
    const database = getDatabase();

    const result = database.prepare(`
        INSERT INTO media_items (
            type,
            title,
            release_year,
            artist,
            parent_id,
            sequence_number
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(
        media.type,
        media.title,
        media.releaseYear ?? null,
        media.artist ?? null,
        media.parentId ?? null,
        media.sequenceNumber ?? null
    );

    return Number(result.lastInsertRowid);
}

export function getMediaById(id: number): MediaItem | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM media_items WHERE id = ?
    `).get(id);

    return row ? mapMedia(row) : null;
}

export function getAllMedia(): MediaItem[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT * FROM media_items ORDER BY id
    `).all();

    return rows.map(mapMedia);
}

export function updateMedia(id: number, media: MediaInput): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE media_items
        SET type = ?,
            title = ?,
            release_year = ?,
            artist = ?,
            parent_id = ?,
            sequence_number = ?
        WHERE id = ?
    `).run(
        media.type,
        media.title,
        media.releaseYear ?? null,
        media.artist ?? null,
        media.parentId ?? null,
        media.sequenceNumber ?? null,
        id
    );

    return Number(result.changes) > 0;
}

export function deleteMedia(id: number): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        DELETE FROM media_items WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}