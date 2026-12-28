/**
 * Gère les sources multimédias enregistrées dans la table sources.
 * Stocke les emplacements locaux ou réseau contenant des médias,
 * ainsi que leur nom, leur type et leur état de disponibilité.
 */

import { getDatabase } from "./database.js";

export type SourceType = "local" | "smb";

export type SourceStatus = "unknown" | "available" | "unavailable";

export interface SourceInput {
    name: string;
    type: SourceType;
    location: string;
    status?: SourceStatus;
}

export interface MediaSource {
    id: number;
    name: string;
    type: SourceType;
    location: string;
    status: SourceStatus;
    createdAt: string;
}

function mapSource(row: Record<string, unknown>): MediaSource {
    return {
        id: Number(row.id),
        name: String(row.name),
        type: row.type as SourceType,
        location: String(row.location),
        status: row.status as SourceStatus,
        createdAt: String(row.created_at)
    };
}

export function createSource(source: SourceInput): number {
    const database = getDatabase();

    const result = database.prepare(`
        INSERT INTO sources (name, type, location, status)
        VALUES (?, ?, ?, ?)
    `).run(
        source.name,
        source.type,
        source.location,
        source.status ?? "unknown"
    );

    return Number(result.lastInsertRowid);
}

export function getSourceById(id: number): MediaSource | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM sources WHERE id = ?
    `).get(id);

    return row ? mapSource(row) : null;
}

export function getSourceByLocation(
    type: SourceType,
    location: string
): MediaSource | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM sources
        WHERE type = ? AND location = ?
    `).get(type, location);

    return row ? mapSource(row) : null;
}

export function getAllSources(): MediaSource[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT * FROM sources ORDER BY id
    `).all();

    return rows.map(mapSource);
}

export function renameSource(id: number, name: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE sources SET name = ? WHERE id = ?
    `).run(name, id);

    return Number(result.changes) > 0;
}

export function updateSourceStatus(
    id: number,
    status: SourceStatus
): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE sources SET status = ? WHERE id = ?
    `).run(status, id);

    return Number(result.changes) > 0;
}

export function deleteSource(id: number): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        DELETE FROM sources WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}