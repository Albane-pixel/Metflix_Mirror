/**
 * Analyse les sources multimédias locales et SMB.
 * Détecte les fichiers ajoutés, modifiés et supprimés, puis
 * synchronise leurs informations avec la base de données.
 * Protège les données existantes en cas de scan incomplet ou d'erreur.
 */

import { readdir, lstat } from "node:fs/promises";
import { join, relative, extname, posix } from "node:path";

import { getDatabase } from "../db/database.js";

import {
    getSourceById,
    updateSourceStatus
} from "../db/sourceRepository.js";

import {
    upsertMediaFile,
    getMediaFilesBySource,
    deleteMediaFile
} from "../db/mediaFileRepository.js";

import { withSmbClient } from "./smbClient.js";
import type { SmbConnectionOptions } from "./smbClient.js";

import {
    getSmbSourceConnectionOptions,
    parseSmbLocation
} from "./smbSources.js";

import { ScanError } from "./scanErrors.js";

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

const activeScans = new Set<number>();

export interface ScannedMediaFile {
    relativePath: string;
    sizeBytes: number;
    modifiedAtMs: number;
}

export interface ScanResult {
    sourceId: number;
    filesDetected: number;
    filesAdded: number;
    filesModified: number;
    filesRemoved: number;
    filesUnchanged: number;
    changedFileIds: number[];
}

export interface ScanOptions {
    confirmEmptySource?: boolean;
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

    const rootBefore = await lstat(rootPath);

    if (!rootBefore.isDirectory()) {
        throw new Error("Invalid local source directory");
    }

    async function scanDirectory(directory: string): Promise<void> {
        const directoryStats = await lstat(directory);

        if (!directoryStats.isDirectory()) {
            throw new Error("Source directory changed during scan");
        }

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

    const rootAfter = await lstat(rootPath);

    if (
        !rootAfter.isDirectory() ||
        rootBefore.dev !== rootAfter.dev ||
        rootBefore.ino !== rootAfter.ino
    ) {
        throw new Error("Source changed during scan");
    }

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
                if (entry.name === "." || entry.name === "..") {
                    continue;
                }

                if (!entry.name || /[/\\\0]/.test(entry.name)) {
                    throw new Error("Invalid SMB directory entry");
                }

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

// Scan and synchronize a media source
export async function scanSource(
    sourceId: number,
    keyPath?: string,
    options: ScanOptions = {}
): Promise<ScanResult> {
    if (activeScans.has(sourceId)) {
        throw new ScanError(
            "SCAN_IN_PROGRESS",
            "Source scan already in progress"
        );
    }

    activeScans.add(sourceId);

    try {
        const source = getSourceById(sourceId);

        if (!source) {
            throw new ScanError(
                "SOURCE_NOT_FOUND",
                "Source not found"
            );
        }

        let files: ScannedMediaFile[];

        // Complete discovery before modifying the database
        try {
            if (source.type === "local") {
                files = await scanLocalDirectory(source.location);
            } else {
                const connection = getSmbSourceConnectionOptions(
                    sourceId,
                    keyPath
                );

                const location = parseSmbLocation(source.location);

                files = await scanSmbDirectory(
                    connection,
                    location.path
                );
            }
        } catch {
            throw new ScanError(
                "SCAN_INCOMPLETE",
                "Unable to complete source scan. Existing files were retained."
            );
        }

        const db = getDatabase();

        const result: ScanResult = {
            sourceId,
            filesDetected: files.length,
            filesAdded: 0,
            filesModified: 0,
            filesRemoved: 0,
            filesUnchanged: 0,
            changedFileIds: []
        };

        db.exec("BEGIN IMMEDIATE");

        try {
            if (!getSourceById(sourceId)) {
                throw new ScanError(
                    "SOURCE_NOT_FOUND",
                    "Source no longer exists"
                );
            }

            const existingFiles = getMediaFilesBySource(sourceId);

            // Protect against accidental removal of an entire source
            if (
                files.length === 0 &&
                existingFiles.length > 0 &&
                !options.confirmEmptySource
            ) {
                throw new ScanError(
                    "EMPTY_SOURCE_CONFIRMATION_REQUIRED",
                    "The source is now empty. Confirmation is required."
                );
            }

            const existingByPath = new Map(
                existingFiles.map(file => [
                    file.relativePath,
                    file
                ])
            );

            const detectedPaths = new Set<string>();

            for (const file of files) {
                detectedPaths.add(file.relativePath);

                const existing = existingByPath.get(file.relativePath);

                if (!existing) {
                    const fileId = upsertMediaFile({
                        sourceId,
                        ...file
                    });

                    result.filesAdded++;
                    result.changedFileIds.push(fileId);
                    continue;
                }

                if (
                    existing.sizeBytes !== file.sizeBytes ||
                    existing.modifiedAtMs !== file.modifiedAtMs
                ) {
                    const fileId = upsertMediaFile({
                        sourceId,
                        ...file
                    });

                    result.filesModified++;
                    result.changedFileIds.push(fileId);
                } else {
                    result.filesUnchanged++;
                }
            }

            for (const existing of existingFiles) {
                if (!detectedPaths.has(existing.relativePath)) {
                    deleteMediaFile(existing.id);

                    result.filesRemoved++;
                }
            }

            updateSourceStatus(sourceId, "available");

            db.exec("COMMIT");
        } catch (error) {
            try {
                db.exec("ROLLBACK");
            } catch {
                console.error("Scan rollback failed");
            }

            throw error;
        }

        return result;

    } catch (error) {
        if (error instanceof ScanError) {
            throw error;
        }

        throw new ScanError(
            "SCAN_PERSISTENCE_FAILED",
            "Unable to save scan results"
        );
    } finally {
        activeScans.delete(sourceId);
    }
}