/**
 * Chiffre et déchiffre les identifiants des sources multimédias
 * avec l'algorithme AES-256-GCM.
 * Vérifie l'intégrité des données et lie les identifiants chiffrés
 * à leur source multimédia.
 */

import {
    createCipheriv,
    createDecipheriv,
    randomBytes
} from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export interface AuthenticatedCredentials {
    username: string;
    password: string;
    domain?: string;
}

export interface EncryptedCredentials {
    ciphertext: Uint8Array;
    iv: Uint8Array;
    authTag: Uint8Array;
}

function getSourceContext(sourceId: number): Buffer {
    if (!Number.isSafeInteger(sourceId) || sourceId < 1) {
        throw new Error("Invalid source ID");
    }

    return Buffer.from(`metflix:source-credentials:v1:${sourceId}`);
}

function isValidCredentials(
    value: unknown
): value is AuthenticatedCredentials {
    return (
        typeof value === "object" &&
        value !== null &&
        "username" in value &&
        typeof value.username === "string" &&
        value.username.trim().length > 0 &&
        "password" in value &&
        typeof value.password === "string" &&
        (!("domain" in value) || typeof value.domain === "string")
    );
}

export function encryptCredentials(
    credentials: AuthenticatedCredentials,
    key: Buffer,
    sourceId: number
): EncryptedCredentials {
    if (!isValidCredentials(credentials)) {
        throw new Error("Invalid source credentials");
    }

    const iv = randomBytes(IV_LENGTH);

    const cipher = createCipheriv(ALGORITHM, key, iv, {
        authTagLength: AUTH_TAG_LENGTH
    });

    cipher.setAAD(getSourceContext(sourceId));

    const data = JSON.stringify({
        username: credentials.username,
        password: credentials.password,
        domain: credentials.domain
    });

    const ciphertext = Buffer.concat([
        cipher.update(data, "utf8"),
        cipher.final()
    ]);

    return {
        ciphertext,
        iv,
        authTag: cipher.getAuthTag()
    };
}

export function decryptCredentials(
    encrypted: EncryptedCredentials,
    key: Buffer,
    sourceId: number
): AuthenticatedCredentials {
    const decipher = createDecipheriv(
        ALGORITHM,
        key,
        encrypted.iv,
        {
            authTagLength: AUTH_TAG_LENGTH
        }
    );

    decipher.setAAD(getSourceContext(sourceId));
    decipher.setAuthTag(encrypted.authTag);

    const decrypted = Buffer.concat([
        decipher.update(encrypted.ciphertext),
        decipher.final()
    ]);

    const credentials: unknown = JSON.parse(
        decrypted.toString("utf8")
    );

    if (!isValidCredentials(credentials)) {
        throw new Error("Invalid decrypted credentials");
    }

    return credentials;
}