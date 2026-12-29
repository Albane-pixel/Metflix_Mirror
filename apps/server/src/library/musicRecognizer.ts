/**
 * Extrait les métadonnées des fichiers audio locaux et SMB.
 * Identifie les pistes, leurs artistes et leurs albums.
 * Enregistre les médias musicaux dans SQLite et les associe
 * aux fichiers correspondants.
 */

import {
    basename,
    extname,
    resolve,
    relative,
    isAbsolute,
    sep,
    posix
} from "node:path";

import { realpath, stat } from "node:fs/promises";

import { parseFile, parseStream } from "music-metadata";
import type { IAudioMetadata } from "music-metadata";

import { getDatabase } from "../db/database.js";
import { getSourceById } from "../db/sourceRepository.js";
import { createMedia } from "../db/mediaRepository.js";

import {
    findAlbumId,
    findTrackId
} from "../db/mediaRecognitionRepository.js";

import {
    getMediaFileById,
    associateMediaFile
} from "../db/mediaFileRepository.js";

import { withSmbClient } from "./smbClient.js";

import {
    getSmbSourceConnectionOptions,
    parseSmbLocation
} from "./smbSources.js";

const AUDIO_EXTENSIONS = new Set([
    ".mp3",
    ".flac",
    ".wav",
    ".ogg",
    ".m4a",
    ".aac",
    ".opus"
]);

export interface MusicMetadata {
    title: string;
    artist: string;
    album: string;
    albumArtist: string;
    releaseYear: number | null;
    trackNumber: number | null;
    discNumber: number | null;
}

export function isSupportedAudioFile(
    filePath: string
): boolean {
    return AUDIO_EXTENSIONS.has(
        extname(filePath).toLowerCase()
    );
}

function cleanTag(value: unknown): string | null {
    if (typeof value !== "string") {
        return null;
    }

    const cleaned = value.trim().normalize("NFC");

    return cleaned || null;
}

function positiveInteger(value: unknown): number | null {
    return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value > 0
        ? value
        : null;
}

function normalizeMetadata(
    metadata: IAudioMetadata,
    filePath: string
): MusicMetadata {
    const { format, common } = metadata;

    // Reject invalid or unreadable audio files
    if (
        !format.sampleRate ||
        format.sampleRate <= 0 ||
        !format.numberOfChannels ||
        format.numberOfChannels <= 0
    ) {
        throw new Error("Invalid or unreadable audio file");
    }

    const albumArtistTag =
        cleanTag(common.albumArtist) ??
        cleanTag(common.albumArtists?.join(", "));

    const artist =
        cleanTag(common.artist) ??
        cleanTag(common.artists?.join(", ")) ??
        albumArtistTag ??
        "Unknown Artist";

    const albumArtist = albumArtistTag ?? artist;

    const title =
        cleanTag(common.title) ??
        cleanTag(basename(filePath, extname(filePath))) ??
        "Unknown Track";

    const album =
        cleanTag(common.album) ??
        "Unknown Album";

    let releaseYear = positiveInteger(common.year);

    if (releaseYear === null && typeof common.date === "string") {
        const dateMatch = /^\d{4}/.exec(common.date);

        if (dateMatch) {
            releaseYear = positiveInteger(Number(dateMatch[0]));
        }
    }

    if (
        releaseYear !== null &&
        releaseYear > new Date().getFullYear() + 1
    ) {
        releaseYear = null;
    }

    return {
        title,
        artist,
        album,
        albumArtist,
        releaseYear,
        trackNumber: positiveInteger(common.trackNumber),
        discNumber: positiveInteger(common.discNumber)
    };
}

// Read metadata from a local or SMB audio file
export async function extractMusicMetadata(
    fileId: number,
    keyPath?: string
): Promise<MusicMetadata | null> {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new Error("Media file not found");
    }

    if (!isSupportedAudioFile(file.relativePath)) {
        return null;
    }

    const source = getSourceById(file.sourceId);

    if (!source) {
        throw new Error("Media source not found");
    }

    let metadata: IAudioMetadata;

    if (source.type === "local") {
        const root = await realpath(source.location);

        const fullPath = await realpath(
            resolve(root, file.relativePath)
        );

        const relativePath = relative(root, fullPath);

        if (
            relativePath === ".." ||
            relativePath.startsWith(`..${sep}`) ||
            isAbsolute(relativePath)
        ) {
            throw new Error("File is outside the media source");
        }

        const stats = await stat(fullPath);

        if (!stats.isFile()) {
            throw new Error("Invalid audio file");
        }

        metadata = await parseFile(fullPath, {
            skipCovers: true
        });
    } else {
        const location = parseSmbLocation(source.location);

        const options = getSmbSourceConnectionOptions(
            source.id,
            keyPath
        );

        const segments = file.relativePath.split("/");

        if (segments.some(segment =>
            !segment ||
            segment === "." ||
            segment === ".." ||
            segment.includes("\\")
        )) {
            throw new Error("Invalid SMB audio file path");
        }

        const remotePath = posix.join(
            location.path,
            file.relativePath
        );

        metadata = await withSmbClient(options, async client => {
            const stream = client.createReadStream(remotePath);

            try {
                return await parseStream(
                    stream,
                    {
                        path: file.relativePath,
                        size: file.sizeBytes
                    },
                    {
                        skipCovers: true
                    }
                );
            } finally {
                stream.destroy();
            }
        });
    }

    return normalizeMetadata(metadata, file.relativePath);
}

// Recognize and associate a music file
export async function recognizeMusicFile(
    fileId: number,
    keyPath?: string
): Promise<number | null> {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new Error("Media file not found");
    }

    if (file.mediaId !== null) {
        return null;
    }

    const metadata = await extractMusicMetadata(
        fileId,
        keyPath
    );

    if (!metadata) {
        return null;
    }

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        const currentFile = getMediaFileById(fileId);

        if (
            !currentFile ||
            currentFile.relativePath !== file.relativePath ||
            currentFile.sizeBytes !== file.sizeBytes ||
            currentFile.modifiedAtMs !== file.modifiedAtMs
        ) {
            throw new Error("Audio file changed during recognition");
        }

        if (currentFile.mediaId !== null) {
            db.exec("COMMIT");
            return null;
        }

        // Find or create the album
        let albumId = findAlbumId(
            metadata.album,
            metadata.albumArtist,
            metadata.releaseYear
        );

        if (albumId === null) {
            albumId = createMedia({
                type: "album",
                title: metadata.album,
                artist: metadata.albumArtist,
                ...(metadata.releaseYear !== null
                    ? { releaseYear: metadata.releaseYear }
                    : {})
            });
        }

        // Find or create the track
        let trackId =
            metadata.trackNumber !== null &&
            metadata.album !== "Unknown Album" &&
            metadata.albumArtist !== "Unknown Artist"
                ? findTrackId(
                    albumId,
                    metadata.title,
                    metadata.artist,
                    metadata.trackNumber
                )
                : null;

        if (trackId === null) {
            trackId = createMedia({
                type: "track",
                title: metadata.title,
                artist: metadata.artist,
                parentId: albumId,
                ...(metadata.releaseYear !== null
                    ? { releaseYear: metadata.releaseYear }
                    : {}),
                ...(metadata.trackNumber !== null
                    ? { sequenceNumber: metadata.trackNumber }
                    : {})
            });
        }

        associateMediaFile(fileId, trackId);

        if (getMediaFileById(fileId)?.mediaId !== trackId) {
            throw new Error("Track association failed");
        }

        db.exec("COMMIT");

        return trackId;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}