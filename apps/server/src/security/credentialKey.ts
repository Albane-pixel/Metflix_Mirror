/**
 * Gère la génération, le stockage et la récupération de la clé
 * utilisée pour chiffrer les identifiants des sources multimédias.
 * La clé est conservée en dehors de la base de données et du dépôt Git,
 * dans un fichier accessible uniquement à son propriétaire.
 */

import { randomBytes } from "node:crypto";
import {
    constants,
    mkdirSync,
    openSync,
    closeSync,
    fstatSync,
    readFileSync,
    writeFileSync
} from "node:fs";

import { homedir } from "node:os";
import { dirname, join } from "node:path";

const KEY_LENGTH = 32;

export const DEFAULT_CREDENTIAL_KEY_PATH = join(
    homedir(),
    ".config",
    "metflix",
    "security",
    "credentials.key"
);

function readCredentialKey(keyPath: string): Buffer {
    const fd = openSync(
        keyPath,
        constants.O_RDONLY | constants.O_NOFOLLOW
    );

    try {
        const stats = fstatSync(fd);

        if (!stats.isFile()) {
            throw new Error("Invalid credential key file");
        }

        if ((stats.mode & 0o077) !== 0) {
            throw new Error("Insecure credential key permissions");
        }

        if (typeof process.getuid === "function" &&
            stats.uid !== process.getuid()) {
            throw new Error("Invalid credential key owner");
        }

        const key = readFileSync(fd);

        if (key.length !== KEY_LENGTH) {
            throw new Error("Invalid credential key length");
        }

        return key;
    } finally {
        closeSync(fd);
    }
}

export function getCredentialKey(
    allowCreate = false,
    keyPath = DEFAULT_CREDENTIAL_KEY_PATH
): Buffer {
    try {
        return readCredentialKey(keyPath);
    } catch (error) {
        if (
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "ENOENT"
        ) {
            throw error;
        }
    }

    if (!allowCreate) {
        throw new Error("Credential encryption key is missing");
    }

    mkdirSync(dirname(keyPath), {
        recursive: true,
        mode: 0o700
    });

    const key = randomBytes(KEY_LENGTH);

    writeFileSync(keyPath, key, {
        flag: "wx",
        mode: 0o600
    });

    return readCredentialKey(keyPath);
}