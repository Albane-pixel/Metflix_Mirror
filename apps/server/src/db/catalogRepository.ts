/**
 * Récupère les données nécessaires à la construction du catalogue.
 * Fournit les médias, leurs fichiers, leur disponibilité
 * et les informations relatives aux images mises en cache.
 */

import { getDatabase } from "./database.js";

import type {
    ArtworkKind
} from "./metadataRepository.js";

export type CatalogMediaType =
    | "movie"
    | "series"
    | "season"
    | "episode"
    | "album"
    | "track";

export type CatalogAvailability =
    | "available"
    | "unavailable"
    | "unknown";

export interface CatalogMediaRow {
    mediaId: number;
    type: CatalogMediaType;
    parentId: number | null;
}

export interface CatalogPlaybackFile {
    fileId: number;
    sourceId: number;
    sourceName: string;
    sourceType: "local" | "smb";
    sizeBytes: number;
    availability: CatalogAvailability;
}

export interface CatalogFileRow extends CatalogPlaybackFile {
    mediaId: number;
}

export interface CatalogArtworkRow {
    mediaId: number;
    kind: ArtworkKind;
}

// Retrieve the media hierarchy
export function getCatalogMediaRows(): CatalogMediaRow[] {
    const rows = getDatabase().prepare(`
        SELECT
            id,
            type,
            parent_id
        FROM media_items
        ORDER BY id
    `).all();

    return rows.map(row => ({
        mediaId: Number(row.id),
        type: row.type as CatalogMediaType,

        parentId: row.parent_id === null
            ? null
            : Number(row.parent_id)
    }));
}

// Retrieve files associated with playable media
export function getCatalogFileRows(): CatalogFileRow[] {
    const rows = getDatabase().prepare(`
        SELECT
            media_files.id AS file_id,
            media_files.media_id,
            media_files.source_id,
            media_files.size_bytes,

            sources.name AS source_name,
            sources.type AS source_type,
            sources.status AS source_status

        FROM media_files

        INNER JOIN media_items
            ON media_items.id = media_files.media_id

        INNER JOIN sources
            ON sources.id = media_files.source_id

        WHERE media_items.type IN (
            'movie',
            'episode',
            'track'
        )

        ORDER BY media_files.id
    `).all();

    return rows.map(row => ({
        fileId: Number(row.file_id),
        mediaId: Number(row.media_id),
        sourceId: Number(row.source_id),
        sourceName: String(row.source_name),
        sourceType: row.source_type as "local" | "smb",
        sizeBytes: Number(row.size_bytes),
        availability:
            row.source_status as CatalogAvailability
    }));
}

// Check which artwork is available locally without reading its binary data
export function getCatalogArtworkRows(): CatalogArtworkRow[] {
    const rows = getDatabase().prepare(`
        SELECT
            media_id,
            kind
        FROM media_artwork
    `).all();

    return rows.map(row => ({
        mediaId: Number(row.media_id),
        kind: row.kind as ArtworkKind
    }));
}