/**
 * Gère les sessions des appareils dans la table sessions.
 * Permet de les créer, les récupérer, les révoquer et les supprimer.
 * Vérifie leur expiration et ne stocke jamais les tokens en clair.
 */

import { randomUUID } from "node:crypto";
import { getDatabase } from "./database.js";

export interface SessionInput {
    deviceId: string;
    tokenHash: string;
    expiresAt: Date;
}

export interface Session {
    id: string;
    deviceId: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
}

function mapSession(row: Record<string, unknown>): Session {
    return {
        id: String(row.id),
        deviceId: String(row.device_id),
        createdAt: String(row.created_at),
        expiresAt: String(row.expires_at),
        revokedAt: row.revoked_at === null
            ? null : String(row.revoked_at)
    };
}

export function createSession(session: SessionInput): string {
    const database = getDatabase();
    const id = randomUUID();

    if (!/^[a-f0-9]{64}$/.test(session.tokenHash)) {
        throw new Error("Invalid SHA-256 token hash");
    }

    if (!Number.isFinite(session.expiresAt.getTime())
        || session.expiresAt.getTime() <= Date.now()) {
        throw new Error("Invalid session expiration date");
    }

    database.prepare(`
        INSERT INTO sessions (
            id,
            device_id,
            token_hash,
            expires_at
        )
        VALUES (?, ?, ?, ?)
    `).run(
        id,
        session.deviceId,
        session.tokenHash,
        session.expiresAt.toISOString()
    );

    return id;
}

export function getSessionById(id: string): Session | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT id, device_id, created_at, expires_at, revoked_at
        FROM sessions WHERE id = ?
    `).get(id);

    return row ? mapSession(row) : null;
}

export function getSessionsByDevice(deviceId: string): Session[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT id, device_id, created_at, expires_at, revoked_at
        FROM sessions WHERE device_id = ?
    `).all(deviceId);

    return rows.map(mapSession);
}

export function getActiveSessionByTokenHash(
    tokenHash: string
): Session | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT id, device_id, created_at, expires_at, revoked_at
        FROM sessions
        WHERE token_hash = ?
        AND revoked_at IS NULL
        AND julianday(expires_at) > julianday('now')
    `).get(tokenHash);

    return row ? mapSession(row) : null;
}

export function revokeSession(id: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE sessions
        SET revoked_at = CURRENT_TIMESTAMP
        WHERE id = ? AND revoked_at IS NULL
    `).run(id);

    return Number(result.changes) > 0;
}

export function deleteSession(id: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        DELETE FROM sessions WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}