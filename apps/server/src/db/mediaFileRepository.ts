/**
 * Gère les fichiers multimédias physiques dans la table media_files.
 * Stocke leurs informations techniques : source, chemin, taille
 * et date de modification.
 * Permet d'associer chaque fichier à un média reconnu.
 */

import { getDatabase } from "./database.js";

export interface MediaFileInput {
    sourceId: number;
    relativePath: string;
    sizeBytes: number;
    modifiedAtMs: number;
}

export interface MediaFile {
    id: number;
    sourceId: number;
    mediaId: number | null;
    relativePath: string;
    sizeBytes: number;
    modifiedAtMs: number;
    lastSeenAt: string;
}

function mapMediaFile(row: Record<string, unknown>): MediaFile {
    return {
        id: Number(row.id),
        sourceId: Number(row.source_id),
        mediaId: row.media_id === null
            ? null : Number(row.media_id),
        relativePath: String(row.relative_path),
        sizeBytes: Number(row.size_bytes),
        modifiedAtMs: Number(row.modified_at_ms),
        lastSeenAt: String(row.last_seen_at)
    };
}

export function upsertMediaFile(file: MediaFileInput): number {
    const database = getDatabase();

    const row = database.prepare(`
        INSERT INTO media_files (
            source_id,
            relative_path,
            size_bytes,
            modified_at_ms
        )
        VALUES (?, ?, ?, ?)
        ON CONFLICT (source_id, relative_path)
        DO UPDATE SET
            size_bytes = excluded.size_bytes,
            modified_at_ms = excluded.modified_at_ms,
            last_seen_at = CURRENT_TIMESTAMP
        RETURNING id
    `).get(
        file.sourceId,
        file.relativePath,
        file.sizeBytes,
        file.modifiedAtMs
    );

    if (!row) {
        throw new Error("Failed to save media file");
    }

    return Number(row.id);
}

export function getMediaFileById(id: number): MediaFile | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM media_files WHERE id = ?
    `).get(id);

    return row ? mapMediaFile(row) : null;
}

export function getMediaFileBySourceAndPath(
    sourceId: number,
    relativePath: string
): MediaFile | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM media_files
        WHERE source_id = ? AND relative_path = ?
    `).get(sourceId, relativePath);

    return row ? mapMediaFile(row) : null;
}

export function getMediaFilesBySource(sourceId: number): MediaFile[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT * FROM media_files WHERE source_id = ?
    `).all(sourceId);

    return rows.map(mapMediaFile);
}

export function getMediaFilesByMedia(mediaId: number): MediaFile[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT * FROM media_files WHERE media_id = ?
    `).all(mediaId);

    return rows.map(mapMediaFile);
}

export function associateMediaFile(
    fileId: number,
    mediaId: number | null
): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE media_files SET media_id = ? WHERE id = ?
    `).run(mediaId, fileId);

    return Number(result.changes) > 0;
}

export function deleteMediaFile(id: number): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        DELETE FROM media_files WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}