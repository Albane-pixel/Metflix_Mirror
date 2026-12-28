/**
 * Analyse les sources multimédias locales et SMB, détecte
 * les fichiers vidéo et audio et enregistre leurs informations
 * dans la base de données.
 */

import { readdir, lstat } from "node:fs/promises";
import { join, relative, extname, posix } from "node:path";

import { getDatabase } from "../db/database.js";
import { getSourceById } from "../db/sourceRepository.js";
import { upsertMediaFile } from "../db/mediaFileRepository.js";

import { withSmbClient } from "./smbClient.js";
import type { SmbConnectionOptions } from "./smbClient.js";

import {
    getSmbSourceConnectionOptions,
    parseSmbLocation
} from "./smbSources.js";

const VIDEO_EXTENSIONS = new Set([
    ".mp4",
    ".mkv",
    ".webm"
]);

const AUDIO_EXTENSIONS = new Set([
    ".mp3",
    ".flac",
    ".wav",
    ".ogg",
    ".m4a",
    ".aac",
    ".opus"
]);

const MAX_SMB_SCAN_DEPTH = 64;

export interface ScannedMediaFile {
    relativePath: string;
    sizeBytes: number;
    modifiedAtMs: number;
}

export interface ScanResult {
    sourceId: number;
    filesDetected: number;
}

export function isSupportedMediaFile(filename: string): boolean {
    const extension = extname(filename).toLowerCase();

    return VIDEO_EXTENSIONS.has(extension) ||
        AUDIO_EXTENSIONS.has(extension);
}

// Scan a local media source recursively
export async function scanLocalDirectory(
    rootPath: string
): Promise<ScannedMediaFile[]> {
    const files: ScannedMediaFile[] = [];

    async function scanDirectory(directory: string): Promise<void> {
        const entries = await readdir(directory, {
            withFileTypes: true
        });

        for (const entry of entries) {
            const fullPath = join(directory, entry.name);

            if (entry.isSymbolicLink()) {
                continue;
            }

            if (entry.isDirectory()) {
                await scanDirectory(fullPath);
                continue;
            }

            if (
                !entry.isFile() ||
                !isSupportedMediaFile(entry.name)
            ) {
                continue;
            }

            const stats = await lstat(fullPath);

            if (!stats.isFile()) {
                continue;
            }

            files.push({
                relativePath: relative(rootPath, fullPath),
                sizeBytes: stats.size,
                modifiedAtMs: Math.trunc(stats.mtimeMs)
            });
        }
    }

    await scanDirectory(rootPath);

    return files;
}

// Scan an SMB media source recursively
export async function scanSmbDirectory(
    options: SmbConnectionOptions,
    rootPath: string
): Promise<ScannedMediaFile[]> {
    return withSmbClient(options, async (client) => {
        const files: ScannedMediaFile[] = [];

        async function scanDirectory(
            directory: string,
            relativeDirectory: string,
            depth: number
        ): Promise<void> {
            if (depth > MAX_SMB_SCAN_DEPTH) {
                throw new Error("Maximum SMB scan depth exceeded");
            }

            const entries = await client.readdir(directory, {
                withFileTypes: true
            });

            for (const entry of entries) {
                const fullPath = posix.join(directory, entry.name);

                const relativePath = posix.join(
                    relativeDirectory,
                    entry.name
                );

                if (entry.isDirectory()) {
                    await scanDirectory(
                        fullPath,
                        relativePath,
                        depth + 1
                    );
                    continue;
                }

                if (
                    !entry.isFile() ||
                    !isSupportedMediaFile(entry.name)
                ) {
                    continue;
                }

                const stats = await client.stat(fullPath);

                if (!stats.isFile) {
                    continue;
                }

                files.push({
                    relativePath,
                    sizeBytes: stats.size,
                    modifiedAtMs: stats.mtime.getTime()
                });
            }
        }

        await scanDirectory(rootPath, "", 0);

        return files;
    });
}

// Scan a media source and save its files
export async function scanSource(
    sourceId: number,
    keyPath?: string
): Promise<ScanResult> {
    const source = getSourceById(sourceId);

    if (!source) {
        throw new Error("Source not found");
    }

    let files: ScannedMediaFile[];

    if (source.type === "local") {
        files = await scanLocalDirectory(source.location);
    } else {
        const options = getSmbSourceConnectionOptions(
            sourceId,
            keyPath
        );

        const location = parseSmbLocation(source.location);

        files = await scanSmbDirectory(options, location.path);
    }

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        for (const file of files) {
            upsertMediaFile({
                sourceId,
                relativePath: file.relativePath,
                sizeBytes: file.sizeBytes,
                modifiedAtMs: file.modifiedAtMs
            });
        }

        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }

    return {
        sourceId,
        filesDetected: files.length
    };
}