/**
 * Gère les appareils enregistrés dans la table devices.
 * Permet de les créer, les récupérer, les renommer, les supprimer
 * et d'enregistrer leur dernière activité.
 */

import { randomUUID } from "node:crypto";
import { getDatabase } from "./database.js";

export type DeviceType = "desktop" | "remote";

export interface DeviceInput {
    name: string;
    type: DeviceType;
}

export interface Device {
    id: string;
    name: string;
    type: DeviceType;
    createdAt: string;
    lastSeenAt: string | null;
}

function mapDevice(row: Record<string, unknown>): Device {
    return {
        id: String(row.id),
        name: String(row.name),
        type: row.type as DeviceType,
        createdAt: String(row.created_at),
        lastSeenAt: row.last_seen_at === null
            ? null : String(row.last_seen_at)
    };
}

export function createDevice(device: DeviceInput): string {
    const database = getDatabase();
    const id = randomUUID();

    database.prepare(`
        INSERT INTO devices (id, name, type)
        VALUES (?, ?, ?)
    `).run(id, device.name, device.type);

    return id;
}

export function getDeviceById(id: string): Device | null {
    const database = getDatabase();

    const row = database.prepare(`
        SELECT * FROM devices WHERE id = ?
    `).get(id);

    return row ? mapDevice(row) : null;
}

export function getAllDevices(): Device[] {
    const database = getDatabase();

    const rows = database.prepare(`
        SELECT * FROM devices ORDER BY created_at
    `).all();

    return rows.map(mapDevice);
}

export function renameDevice(id: string, name: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE devices SET name = ? WHERE id = ?
    `).run(name, id);

    return Number(result.changes) > 0;
}

export function updateDeviceLastSeen(id: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        UPDATE devices
        SET last_seen_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}

export function deleteDevice(id: string): boolean {
    const database = getDatabase();

    const result = database.prepare(`
        DELETE FROM devices WHERE id = ?
    `).run(id);

    return Number(result.changes) > 0;
}