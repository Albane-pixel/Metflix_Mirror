/**
 * Gère la persistance de la progression de lecture dans SQLite.
 * Permet de récupérer, sauvegarder et supprimer la position
 * de lecture associée à un fichier multimédia.
 */

import { getDatabase } from "./database.js";

export interface StoredPlaybackProgress {
    fileId: number;
    positionSeconds: number;
    durationSeconds: number | null;
    completed: boolean;
    fileSizeBytes: number;
    fileModifiedAtMs: number;
    updatedAtMs: number;
}

interface PlaybackProgressRow {
    file_id: number;
    position_seconds: number;
    duration_seconds: number | null;
    completed: number;
    file_size_bytes: number;
    file_modified_at_ms: number;
    updated_at_ms: number;
}

// Retrieve persisted playback progress
export function getStoredPlaybackProgress(
    fileId: number
): StoredPlaybackProgress | null {
    const row = getDatabase().prepare(`
        SELECT
            file_id,
            position_seconds,
            duration_seconds,
            completed,
            file_size_bytes,
            file_modified_at_ms,
            updated_at_ms
        FROM playback_progress
        WHERE file_id = ?
    `).get(fileId) as PlaybackProgressRow | undefined;

    if (!row) {
        return null;
    }

    return {
        fileId: row.file_id,
        positionSeconds: row.position_seconds,
        durationSeconds: row.duration_seconds,
        completed: row.completed === 1,
        fileSizeBytes: row.file_size_bytes,
        fileModifiedAtMs: row.file_modified_at_ms,
        updatedAtMs: row.updated_at_ms
    };
}

// Insert or update playback progress
export function saveStoredPlaybackProgress(
    progress: StoredPlaybackProgress
): void {
    getDatabase().prepare(`
        INSERT INTO playback_progress (
            file_id,
            position_seconds,
            duration_seconds,
            completed,
            file_size_bytes,
            file_modified_at_ms,
            updated_at_ms
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)

        ON CONFLICT(file_id)
        DO UPDATE SET
            position_seconds = excluded.position_seconds,
            duration_seconds = excluded.duration_seconds,
            completed = excluded.completed,
            file_size_bytes = excluded.file_size_bytes,
            file_modified_at_ms = excluded.file_modified_at_ms,
            updated_at_ms = excluded.updated_at_ms
    `).run(
        progress.fileId,
        progress.positionSeconds,
        progress.durationSeconds,
        progress.completed ? 1 : 0,
        progress.fileSizeBytes,
        progress.fileModifiedAtMs,
        progress.updatedAtMs
    );
}

// Delete persisted playback progress
export function deleteStoredPlaybackProgress(
    fileId: number
): boolean {
    const result = getDatabase().prepare(`
        DELETE FROM playback_progress
        WHERE file_id = ?
    `).run(fileId);

    return Number(result.changes) > 0;
}