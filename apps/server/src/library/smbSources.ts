/**
 * Gère les sources multimédias accessibles via le protocole SMB.
 * Valide leurs adresses, vérifie leur accessibilité et enregistre
 * les sources réseau dans la base de données.
 */

import {
    createSource,
    getSourceByLocation,
    getAllSources
} from "../db/sourceRepository.js";

import { listSmbDirectory } from "./smbClient.js";
import type { SmbAuthentication } from "./smbClient.js";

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
    credentials: SmbCredentials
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

    return createSource({
        name: normalizedName,
        type: "smb",
        location: source.location,
        status: "available"
    });
}

export function getSmbSources() {
    return getAllSources().filter(source => source.type === "smb");
}