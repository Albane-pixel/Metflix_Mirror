/**
 * Gère les sources multimédias et leur logique métier.
 * Vérifie l'existence et l'accessibilité des dossiers locaux,
 * empêche les doublons et utilise sourceRepository pour la persistance.
 */

import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";

import {
    createSource,
    getSourceById,
    getSourceByLocation,
    getAllSources,
    renameSource,
    deleteSource
} from "../db/sourceRepository.js";

import type { MediaSource } from "../db/sourceRepository.js";

export async function addLocalSource(
    name: string,
    location: string
): Promise<MediaSource> {
    if (!name.trim()) {
        throw new Error("Source name must not be empty");
    }

    if (!isAbsolute(location)) {
        throw new Error("Source path must be absolute");
    }

    // Resolve the actual directory path
    const resolvedPath = await realpath(location);

    // Check that the source is a directory
    const stats = await stat(resolvedPath);

    if (!stats.isDirectory()) {
        throw new Error("Source must be a directory");
    }

    // Check directory permissions
    await access(resolvedPath, constants.R_OK | constants.X_OK);

    // Prevent duplicate sources
    if (getSourceByLocation("local", resolvedPath)) {
        throw new Error("Source already exists");
    }

    const id = createSource({
        name: name.trim(),
        type: "local",
        location: resolvedPath,
        status: "available"
    });

    const source = getSourceById(id);

    if (!source) {
        throw new Error("Failed to retrieve created source");
    }

    return source;
}

export function getLocalSources(): MediaSource[] {
    return getAllSources().filter(
        (source) => source.type === "local"
    );
}

export function getLocalSourceById(id: number): MediaSource | null {
    const source = getSourceById(id);

    return source?.type === "local" ? source : null;
}

export function renameLocalSource(id: number, name: string): boolean {
    if (!name.trim()) {
        throw new Error("Source name must not be empty");
    }

    if (!getLocalSourceById(id)) {
        return false;
    }

    return renameSource(id, name.trim());
}

export function removeLocalSource(id: number): boolean {
    if (!getLocalSourceById(id)) {
        return false;
    }

    return deleteSource(id);
}