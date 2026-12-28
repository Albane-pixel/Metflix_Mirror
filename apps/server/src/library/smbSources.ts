/**
 * Gère les sources multimédias accessibles via le protocole SMB.
 * Valide leurs adresses, vérifie leur accessibilité, enregistre
 * les sources et assure la persistance sécurisée de leurs identifiants.
 */

import { getDatabase } from "../db/database.js";

import {
    createSource,
    getSourceById,
    getSourceByLocation,
    getAllSources,
    updateSourceStatus
} from "../db/sourceRepository.js";

import {
    saveSourceCredentials,
    getSourceCredentials
} from "../db/sourceCredentialsRepository.js";

import { listSmbDirectory } from "./smbClient.js";

import type {
    SmbAuthentication,
    SmbConnectionOptions
} from "./smbClient.js";

export type SmbCredentials = SmbAuthentication;

export function parseSmbLocation(location: string) {
    const url = new URL(location.trim());

    if (url.protocol !== "smb:" || !url.hostname) {
        throw new Error("Invalid SMB address");
    }

    if (url.username || url.password) {
        throw new Error("Credentials must not be included in the SMB address");
    }

    if (url.search || url.hash) {
        throw new Error("Invalid SMB address");
    }

    const segments = url.pathname
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);

    if (segments.length === 0) {
        throw new Error("SMB share name is required");
    }

    if (segments.some(segment =>
        segment === "." ||
        segment === ".." ||
        /[/\\\0]/.test(segment)
    )) {
        throw new Error("Invalid SMB path");
    }

    const port = url.port ? Number(url.port) : 445;

    if (port < 1 || port > 65535) {
        throw new Error("Invalid SMB port");
    }

    const hostname = url.hostname.toLowerCase();
    const host = hostname.replace(/^\[|\]$/g, "");

    const normalizedLocation =
        `smb://${hostname}${port === 445 ? "" : `:${port}`}/` +
        segments.map(encodeURIComponent).join("/");

    return {
        host,
        port,
        path: segments.join("/"),
        location: normalizedLocation
    };
}

export async function addSmbSource(
    name: string,
    location: string,
    credentials: SmbCredentials,
    keyPath?: string
) {
    const normalizedName = name.trim();

    if (!normalizedName) {
        throw new Error("Source name is required");
    }

    const source = parseSmbLocation(location);

    if (getSourceByLocation("smb", source.location)) {
        throw new Error("SMB source already exists");
    }

    await listSmbDirectory(
        {
            host: source.host,
            port: source.port,
            ...credentials
        },
        source.path
    );

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        const sourceId = createSource({
            name: normalizedName,
            type: "smb",
            location: source.location,
            status: "available"
        });

        saveSourceCredentials(sourceId, credentials, keyPath);

        db.exec("COMMIT");

        return sourceId;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

export function getSmbSources() {
    return getAllSources().filter(source => source.type === "smb");
}

export function getSmbSourceConnectionOptions(
    sourceId: number,
    keyPath?: string
): SmbConnectionOptions {
    const source = getSourceById(sourceId);

    if (!source || source.type !== "smb") {
        throw new Error("SMB source not found");
    }

    const credentials = getSourceCredentials(sourceId, keyPath);

    if (!credentials) {
        throw new Error("SMB source authentication is not configured");
    }

    const location = parseSmbLocation(source.location);

    return {
        host: location.host,
        port: location.port,
        ...credentials
    };
}

export async function updateSmbSourceCredentials(
    sourceId: number,
    credentials: SmbCredentials,
    keyPath?: string
) {
    const source = getSourceById(sourceId);

    if (!source || source.type !== "smb") {
        throw new Error("SMB source not found");
    }

    const location = parseSmbLocation(source.location);

    // Check the new credentials before replacing the old ones
    await listSmbDirectory(
        {
            host: location.host,
            port: location.port,
            ...credentials
        },
        location.path
    );

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        saveSourceCredentials(sourceId, credentials, keyPath);

        updateSourceStatus(sourceId, "available");

        const updatedSource = getSourceById(sourceId);

        db.exec("COMMIT");

        return updatedSource;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}