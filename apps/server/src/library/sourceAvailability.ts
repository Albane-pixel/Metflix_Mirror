/**
 * Vérifie la disponibilité des sources multimédias locales et SMB.
 * Met à jour leur statut dans la base de données sans supprimer
 * les médias déjà enregistrés lorsqu'une source devient inaccessible.
 */

import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";

import {
    getSourceById,
    getAllSources,
    updateSourceStatus
} from "../db/sourceRepository.js";

import {
    getSmbSourceConnectionOptions,
    parseSmbLocation
} from "./smbSources.js";

import { listSmbDirectory } from "./smbClient.js";

export interface SourceAvailabilityResult {
    sourceId: number;
    status: "available" | "unavailable";
    error?: string;
}

export async function checkSourceAvailability(
    sourceId: number,
    keyPath?: string
): Promise<SourceAvailabilityResult> {
    const source = getSourceById(sourceId);

    if (!source) {
        throw new Error("Source not found");
    }

    let result: SourceAvailabilityResult;

    try {
        if (source.type === "local") {
            const stats = await stat(source.location);

            if (!stats.isDirectory()) {
                throw new Error("Source is not a directory");
            }

            await access(
                source.location,
                constants.R_OK | constants.X_OK
            );
        } else {
            const options = getSmbSourceConnectionOptions(
                source.id,
                keyPath
            );

            const location = parseSmbLocation(source.location);

            await listSmbDirectory(options, location.path);
        }

        result = {
            sourceId,
            status: "available"
        };
    } catch {
        result = {
            sourceId,
            status: "unavailable",
            error: source.type === "local"
                ? "Local source is inaccessible"
                : "SMB source is inaccessible. Check the connection and credentials."
        };
    }

    updateSourceStatus(sourceId, result.status);

    return result;
}

export async function checkAllSourcesAvailability(
    keyPath?: string
): Promise<SourceAvailabilityResult[]> {
    const sources = getAllSources();
    const results: SourceAvailabilityResult[] = [];

    for (const source of sources) {
        results.push(
            await checkSourceAvailability(source.id, keyPath)
        );
    }

    return results;
}