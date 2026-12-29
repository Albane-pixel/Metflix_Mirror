/**
 * Gère la persistance des sélections et corrections manuelles.
 * Conserve les choix de l'utilisateur indépendamment
 * des métadonnées récupérées automatiquement.
 */

import { getDatabase } from "./database.js";

export interface MetadataSelection {
    provider: "tmdb" | "musicbrainz";
    externalId: string;
}

export interface MetadataOverrides {
    title?: string;
    artist?: string | null;
    overview?: string | null;
    releaseDate?: string | null;
    runtimeMinutes?: number | null;
    genres?: string[];
    cast?: string[];
    sequenceNumber?: number;
}

export function getMetadataSelection(
    mediaId: number
): MetadataSelection | null {
    const row = getDatabase().prepare(`
        SELECT provider, external_id
        FROM media_metadata_selections
        WHERE media_id = ?
    `).get(mediaId);

    if (!row) {
        return null;
    }

    return {
        provider: row.provider as MetadataSelection["provider"],
        externalId: String(row.external_id)
    };
}

// Invalidate cached metadata for a media item and its descendants
function invalidateMetadataTree(
    mediaId: number,
    includeRoot: boolean
): void {
    getDatabase().prepare(`
        WITH RECURSIVE descendants(id) AS (
            SELECT id
            FROM media_items
            WHERE id = ?

            UNION

            SELECT media_items.id
            FROM media_items
            JOIN descendants
                ON media_items.parent_id = descendants.id
        )

        DELETE FROM media_metadata
        WHERE media_id IN (
            SELECT id FROM descendants
        )
        AND (? = 1 OR media_id <> ?)
    `).run(
        mediaId,
        includeRoot ? 1 : 0,
        mediaId
    );
}

// Called inside the metadata repository transaction
export function writeMetadataSelection(
    mediaId: number,
    selection: MetadataSelection
): void {
    const previous = getMetadataSelection(mediaId);

    getDatabase().prepare(`
        INSERT INTO media_metadata_selections (
            media_id,
            provider,
            external_id,
            updated_at_ms
        )
        VALUES (?, ?, ?, ?)

        ON CONFLICT(media_id) DO UPDATE SET
            provider = excluded.provider,
            external_id = excluded.external_id,
            updated_at_ms = excluded.updated_at_ms
    `).run(
        mediaId,
        selection.provider,
        selection.externalId,
        Date.now()
    );

    if (
        previous?.provider !== selection.provider ||
        previous?.externalId !== selection.externalId
    ) {
        invalidateMetadataTree(mediaId, false);
    }
}

export function clearMetadataSelection(
    mediaId: number
): void {
    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        const result = db.prepare(`
            DELETE FROM media_metadata_selections
            WHERE media_id = ?
        `).run(mediaId);

        if (Number(result.changes) > 0) {
            invalidateMetadataTree(mediaId, true);
        }

        db.exec("COMMIT");

    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

export function getMetadataOverrides(
    mediaId: number
): MetadataOverrides {
    const row = getDatabase().prepare(`
        SELECT overrides_json
        FROM media_metadata_overrides
        WHERE media_id = ?
    `).get(mediaId);

    return row
        ? JSON.parse(
            String(row.overrides_json)
        ) as MetadataOverrides
        : {};
}

export function saveMetadataOverrides(
    mediaId: number,
    overrides: MetadataOverrides
): void {
    const db = getDatabase();

    const previous = getMetadataOverrides(mediaId);

    db.exec("BEGIN IMMEDIATE");

    try {
        db.prepare(`
            INSERT INTO media_metadata_overrides (
                media_id,
                overrides_json,
                updated_at_ms
            )
            VALUES (?, ?, ?)

            ON CONFLICT(media_id) DO UPDATE SET
                overrides_json = excluded.overrides_json,
                updated_at_ms = excluded.updated_at_ms
        `).run(
            mediaId,
            JSON.stringify(overrides),
            Date.now()
        );

        if (
            previous.sequenceNumber !==
            overrides.sequenceNumber
        ) {
            invalidateMetadataTree(mediaId, true);
        }

        db.exec("COMMIT");

    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

export function deleteMetadataOverrides(
    mediaId: number
): void {
    const db = getDatabase();

    const previous = getMetadataOverrides(mediaId);

    db.exec("BEGIN IMMEDIATE");

    try {
        db.prepare(`
            DELETE FROM media_metadata_overrides
            WHERE media_id = ?
        `).run(mediaId);

        if (previous.sequenceNumber !== undefined) {
            invalidateMetadataTree(mediaId, true);
        }

        db.exec("COMMIT");

    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}