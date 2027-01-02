/**
 * Gère la persistance des favoris et du statut de visionnage.
 * Permet de consulter et de modifier ces informations
 * indépendamment des métadonnées multimédias.
 */

import { getDatabase } from "./database.js";

export interface MediaState {
    favorite: boolean;
    watched: boolean;
}

interface MediaStateRow {
    media_id: number;
    favorite: number;
    watched: number;
}

// Retrieve the state of a specific media item
export function getMediaState(
    mediaId: number
): MediaState {
    const row = getDatabase().prepare(`
        SELECT media_id, favorite, watched
        FROM media_state
        WHERE media_id = ?
    `).get(mediaId) as MediaStateRow | undefined;

    return {
        favorite: row?.favorite === 1,
        watched: row?.watched === 1
    };
}

// Retrieve all persisted media states
export function getAllMediaStates(): Map<number, MediaState> {
    const rows = getDatabase().prepare(`
        SELECT media_id, favorite, watched
        FROM media_state
    `).all() as unknown as MediaStateRow[];

    const states = new Map<number, MediaState>();

    for (const row of rows) {
        states.set(row.media_id, {
            favorite: row.favorite === 1,
            watched: row.watched === 1
        });
    }

    return states;
}

// Add or remove a media item from favorites
export function setMediaFavorite(
    mediaId: number,
    favorite: boolean
): void {
    getDatabase().prepare(`
        INSERT INTO media_state (
            media_id,
            favorite
        )
        VALUES (?, ?)

        ON CONFLICT(media_id)
        DO UPDATE SET
            favorite = excluded.favorite,
            updated_at = CURRENT_TIMESTAMP
    `).run(
        mediaId,
        favorite ? 1 : 0
    );
}

// Mark a media item as watched or unwatched
export function setMediaWatched(
    mediaId: number,
    watched: boolean
): void {
    getDatabase().prepare(`
        INSERT INTO media_state (
            media_id,
            watched
        )
        VALUES (?, ?)

        ON CONFLICT(media_id)
        DO UPDATE SET
            watched = excluded.watched,
            updated_at = CURRENT_TIMESTAMP
    `).run(
        mediaId,
        watched ? 1 : 0
    );
}