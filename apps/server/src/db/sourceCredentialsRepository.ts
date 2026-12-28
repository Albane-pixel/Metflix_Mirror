/**
 * Gère la persistance des identifiants des sources SMB dans SQLite.
 * Chiffre les identifiants avant leur enregistrement et les déchiffre
 * uniquement lorsqu'ils sont nécessaires à une connexion.
 */

import { getDatabase } from "./database.js";
import { getSourceById } from "./sourceRepository.js";

import { getCredentialKey } from "../security/credentialKey.js";

import {
    encryptCredentials,
    decryptCredentials
} from "../security/credentialEncryption.js";

import type {
    SmbAuthentication
} from "../library/smbClient.js";

export function saveSourceCredentials(
    sourceId: number,
    credentials: SmbAuthentication,
    keyPath?: string
): void {
    const db = getDatabase();
    const source = getSourceById(sourceId);

    if (!source || source.type !== "smb") {
        throw new Error("SMB source not found");
    }

    const statement = db.prepare(`
        INSERT INTO source_credentials (
            source_id,
            mode,
            ciphertext,
            iv,
            auth_tag
        )
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
            mode = excluded.mode,
            ciphertext = excluded.ciphertext,
            iv = excluded.iv,
            auth_tag = excluded.auth_tag
    `);

    if (credentials.mode === "guest") {
        statement.run(sourceId, "guest", null, null, null);
        return;
    }

    const existingCredentials = db.prepare(`
        SELECT 1
        FROM source_credentials
        WHERE mode = 'authenticated'
        LIMIT 1
    `).get();

    const key = getCredentialKey(!existingCredentials, keyPath);

    const encrypted = encryptCredentials(
        credentials,
        key,
        sourceId
    );

    statement.run(
        sourceId,
        "authenticated",
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag
    );
}

export function getSourceCredentials(
    sourceId: number,
    keyPath?: string
): SmbAuthentication | null {
    const db = getDatabase();

    const row = db.prepare(`
        SELECT mode, ciphertext, iv, auth_tag
        FROM source_credentials
        WHERE source_id = ?
    `).get(sourceId);

    if (!row) {
        return null;
    }

    if (row.mode === "guest") {
        return { mode: "guest" };
    }

    if (
        row.mode !== "authenticated" ||
        !(row.ciphertext instanceof Uint8Array) ||
        !(row.iv instanceof Uint8Array) ||
        !(row.auth_tag instanceof Uint8Array)
    ) {
        throw new Error("Invalid stored source credentials");
    }

    const key = getCredentialKey(false, keyPath);

    const credentials = decryptCredentials(
        {
            ciphertext: row.ciphertext,
            iv: row.iv,
            authTag: row.auth_tag
        },
        key,
        sourceId
    );

    return {
        ...credentials,
        mode: "authenticated"
    };
}