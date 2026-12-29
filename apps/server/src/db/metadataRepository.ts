/**
 * Gère la persistance des métadonnées externes dans SQLite.
 * Permet d'enregistrer, récupérer et supprimer les informations
 * enrichies ainsi que les images mises en cache.
 */

import { getDatabase } from "./database.js";
import {
    writeMetadataSelection
} from "./metadataCorrectionRepository.js";

import type {
    ExternalMetadata
} from "../library/enricher.js";

export type ArtworkKind = "poster" | "backdrop";

export type ArtworkMimeType =
    | "image/jpeg"
    | "image/png"
    | "image/webp";

export interface CachedMetadata {
    mediaId: number;
    metadata: ExternalMetadata;
    language: string | null;
    fetchedAtMs: number;
}

export interface CachedArtwork {
    mediaId: number;
    kind: ArtworkKind;
    sourceUrl: string;
    mimeType: ArtworkMimeType;
    data: Buffer;
    fetchedAtMs: number;
}

// Retrieve previously stored metadata
export function getCachedMetadata(
    mediaId: number
): CachedMetadata | null {
    const row = getDatabase().prepare(`
        SELECT
            metadata_json,
            language,
            fetched_at_ms
        FROM media_metadata
        WHERE media_id = ?
    `).get(mediaId);

    if (!row) {
        return null;
    }

    return {
        mediaId,

        metadata: JSON.parse(
            String(row.metadata_json)
        ) as ExternalMetadata,

        language:
            row.language === null
                ? null
                : String(row.language),

        fetchedAtMs: Number(row.fetched_at_ms)
    };
}

// Insert or update external metadata
export function saveCachedMetadata(
    mediaId: number,
    metadata: ExternalMetadata,
    language: string | null,
    fetchedAtMs = Date.now(),
    manualSelection = false
): void {
    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        db.prepare(`
            INSERT INTO media_metadata (
                media_id,
                provider,
                external_id,
                language,
                metadata_json,
                fetched_at_ms
            )
            VALUES (?, ?, ?, ?, ?, ?)

            ON CONFLICT(media_id) DO UPDATE SET
                provider = excluded.provider,
                external_id = excluded.external_id,
                language = excluded.language,
                metadata_json = excluded.metadata_json,
                fetched_at_ms = excluded.fetched_at_ms
        `).run(
            mediaId,
            metadata.provider,
            String(metadata.externalId),
            language,
            JSON.stringify(metadata),
            fetchedAtMs
        );

        // Remove artwork whose source URL has changed
        db.prepare(`
            DELETE FROM media_artwork
            WHERE media_id = ?
            AND (
                (
                    kind = 'poster'
                    AND source_url IS NOT ?
                )
                OR
                (
                    kind = 'backdrop'
                    AND source_url IS NOT ?
                )
            )
        `).run(
            mediaId,
            metadata.posterUrl,
            metadata.backdropUrl
        );

        if (manualSelection) {
            writeMetadataSelection(mediaId, {
                provider: metadata.provider,
                externalId: String(metadata.externalId)
            });
        }

        db.exec("COMMIT");

    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

// Retrieve artwork stored locally
export function getCachedArtwork(
    mediaId: number,
    kind: ArtworkKind
): CachedArtwork | null {
    const row = getDatabase().prepare(`
        SELECT
            source_url,
            mime_type,
            image_data,
            fetched_at_ms
        FROM media_artwork
        WHERE media_id = ?
        AND kind = ?
    `).get(mediaId, kind);

    if (!row) {
        return null;
    }

    if (!(row.image_data instanceof Uint8Array)) {
        throw new Error("Invalid cached artwork data");
    }

    return {
        mediaId,
        kind,
        sourceUrl: String(row.source_url),
        mimeType: row.mime_type as ArtworkMimeType,
        data: Buffer.from(row.image_data),
        fetchedAtMs: Number(row.fetched_at_ms)
    };
}

// Insert or update locally cached artwork
export function saveCachedArtwork(
    mediaId: number,
    kind: ArtworkKind,
    sourceUrl: string,
    mimeType: ArtworkMimeType,
    data: Buffer,
    fetchedAtMs = Date.now()
): boolean {
    const cached = getCachedMetadata(mediaId);

    if (!cached) {
        return false;
    }

    const expectedUrl = kind === "poster"
        ? cached.metadata.posterUrl
        : cached.metadata.backdropUrl;

    // Avoid saving outdated artwork after a metadata update
    if (expectedUrl !== sourceUrl) {
        return false;
    }

    getDatabase().prepare(`
        INSERT INTO media_artwork (
            media_id,
            kind,
            source_url,
            mime_type,
            image_data,
            fetched_at_ms
        )
        VALUES (?, ?, ?, ?, ?, ?)

        ON CONFLICT(media_id, kind) DO UPDATE SET
            source_url = excluded.source_url,
            mime_type = excluded.mime_type,
            image_data = excluded.image_data,
            fetched_at_ms = excluded.fetched_at_ms
    `).run(
        mediaId,
        kind,
        sourceUrl,
        mimeType,
        data,
        fetchedAtMs
    );

    return true;
}

// Remove metadata and associated artwork
export function deleteCachedMetadata(
    mediaId: number
): boolean {
    const result = getDatabase().prepare(`
        DELETE FROM media_metadata
        WHERE media_id = ?
    `).run(mediaId);

    return Number(result.changes) > 0;
}