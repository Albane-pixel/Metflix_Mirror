/**
 * Gère la progression de lecture des fichiers multimédias.
 * Valide les informations transmises par le lecteur,
 * détermine la position de reprise et marque automatiquement
 * les films et épisodes terminés comme visionnés.
 */

import { getDatabase } from "../db/database.js";

import {
    getMediaFileById
} from "../db/mediaFileRepository.js";

import {
    getMediaById
} from "../db/mediaRepository.js";

import {
    setMediaWatched
} from "../db/mediaStateRepository.js";

import {
    getStoredPlaybackProgress,
    saveStoredPlaybackProgress,
    deleteStoredPlaybackProgress
} from "../db/playbackProgressRepository.js";

import type {
    StoredPlaybackProgress
} from "../db/playbackProgressRepository.js";

export class PlaybackProgressError extends Error {
    constructor(
        public readonly status: number,
        message: string
    ) {
        super(message);
        this.name = "PlaybackProgressError";
    }
}

export interface PlaybackProgress {
    fileId: number;
    mediaId: number | null;
    positionSeconds: number;
    durationSeconds: number | null;
    resumePositionSeconds: number;
    completed: boolean;
    updatedAtMs: number | null;
}

interface PlaybackProgressInput {
    positionSeconds: number;
    durationSeconds: number | null;
    completed: boolean;
}

type IndexedMediaFile =
    NonNullable<ReturnType<typeof getMediaFileById>>;

// Validate playback information received from the player
function validatePlaybackProgress(
    input: unknown
): PlaybackProgressInput {
    if (
        typeof input !== "object" ||
        input === null ||
        Array.isArray(input)
    ) {
        throw new PlaybackProgressError(
            400,
            "Invalid playback progress"
        );
    }

    const values = input as Record<string, unknown>;

    const positionSeconds = values.positionSeconds;

    const durationSeconds = values.durationSeconds;

    const completed = values.completed;

    if (
        typeof positionSeconds !== "number" ||
        !Number.isFinite(positionSeconds) ||
        positionSeconds < 0 ||
        positionSeconds > Number.MAX_SAFE_INTEGER
    ) {
        throw new PlaybackProgressError(
            400,
            "Invalid playback position"
        );
    }

    if (
        durationSeconds !== null &&
        (
            typeof durationSeconds !== "number" ||
            !Number.isFinite(durationSeconds) ||
            durationSeconds <= 0 ||
            durationSeconds > Number.MAX_SAFE_INTEGER
        )
    ) {
        throw new PlaybackProgressError(
            400,
            "Invalid media duration"
        );
    }

    if (
        durationSeconds !== null &&
        positionSeconds > durationSeconds
    ) {
        throw new PlaybackProgressError(
            400,
            "Playback position exceeds media duration"
        );
    }

    if (
        completed !== undefined &&
        typeof completed !== "boolean"
    ) {
        throw new PlaybackProgressError(
            400,
            "Completed must be a boolean"
        );
    }

    const reachedEnd =
        durationSeconds !== null &&
        positionSeconds >= durationSeconds;

    return {
        positionSeconds,
        durationSeconds,
        completed: completed === true || reachedEnd
    };
}

// Retrieve an indexed media file
function requireMediaFile(
    fileId: number
): IndexedMediaFile {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new PlaybackProgressError(
            404,
            "Media file not found"
        );
    }

    return file;
}

// Convert persisted progress to the public API format
function formatPlaybackProgress(
    file: IndexedMediaFile,
    stored: StoredPlaybackProgress | null
): PlaybackProgress {
    const validProgress =
        stored !== null &&
        stored.fileSizeBytes === file.sizeBytes &&
        stored.fileModifiedAtMs === file.modifiedAtMs;

    if (!validProgress) {
        return {
            fileId: file.id,
            mediaId: file.mediaId,
            positionSeconds: 0,
            durationSeconds: null,
            resumePositionSeconds: 0,
            completed: false,
            updatedAtMs: null
        };
    }

    return {
        fileId: file.id,
        mediaId: file.mediaId,
        positionSeconds: stored.positionSeconds,
        durationSeconds: stored.durationSeconds,

        resumePositionSeconds: stored.completed
            ? 0
            : stored.positionSeconds,

        completed: stored.completed,
        updatedAtMs: stored.updatedAtMs
    };
}

// Retrieve the playback progress of a media file
export function getPlaybackProgress(
    fileId: number
): PlaybackProgress {
    const file = requireMediaFile(fileId);

    const stored = getStoredPlaybackProgress(
        fileId
    );

    return formatPlaybackProgress(file, stored);
}

// Save playback progress and update watched status if completed
export function savePlaybackProgress(
    fileId: number,
    input: unknown
): PlaybackProgress {
    const progress = validatePlaybackProgress(input);

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        const file = requireMediaFile(fileId);

        const stored: StoredPlaybackProgress = {
            fileId,
            positionSeconds: progress.positionSeconds,
            durationSeconds: progress.durationSeconds,
            completed: progress.completed,
            fileSizeBytes: file.sizeBytes,
            fileModifiedAtMs: file.modifiedAtMs,
            updatedAtMs: Date.now()
        };

        saveStoredPlaybackProgress(stored);

        // Automatically mark completed movies and episodes as watched
        if (
            progress.completed &&
            file.mediaId !== null
        ) {
            const media = getMediaById(file.mediaId);

            if (
                media &&
                (
                    media.type === "movie" ||
                    media.type === "episode"
                )
            ) {
                setMediaWatched(media.id, true);
            }
        }

        const result = formatPlaybackProgress(
            file,
            stored
        );

        db.exec("COMMIT");

        return result;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

// Reset the playback progress without changing media state
export function resetPlaybackProgress(
    fileId: number
): void {
    requireMediaFile(fileId);

    deleteStoredPlaybackProgress(fileId);
}