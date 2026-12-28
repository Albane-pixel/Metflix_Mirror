/**
 * Reconnaît les médias à partir des informations de leurs fichiers.
 * Identifie les titres et les années des films, enregistre les médias
 * reconnus dans SQLite et les associe aux fichiers correspondants.
 */

import { basename, extname } from "node:path";

import { getDatabase } from "../db/database.js";
import { createMedia } from "../db/mediaRepository.js";
import { findMovieId } from "../db/mediaRecognitionRepository.js";

import {
    getMediaFileById,
    getMediaFilesBySource,
    associateMediaFile
} from "../db/mediaFileRepository.js";

const VIDEO_EXTENSIONS = new Set([
    ".mp4",
    ".mkv",
    ".webm"
]);

const EPISODE_PATTERN =
    /\b(?:s\d{1,3}[\s-]*e\d{1,4}|\d{1,3}x\d{1,4})(?!\d)/i;

const TECHNICAL_SUFFIX =
    /[\s([]+(?:\d{3,4}p|[248]k|blu[ -]?ray|b[dr]rip|web[ -]?(?:dl|rip)|hdtv|dvdrip|x26[45]|h[ ]?26[45]|hevc|av1|remux|hdr10\+?|hdr)(?=$|[\s)\]])/i;

const RELEASE_SUFFIX =
    /^(?:extended|unrated|remastered|theatrical|proper|repack|director|french|truefrench|multi|vostfr)\b/i;

export interface MovieRecognitionResult {
    title: string;
    releaseYear: number | null;
}

export interface RecognitionSummary {
    recognized: number;
    skipped: number;
    failed: number;
    mediaIds: number[];
}

function cleanTitle(value: string): string {
    return value
        .replace(/[\s([-]+$/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .normalize("NFC");
}

// Recognize a movie from its filename
export function recognizeMovie(
    filePath: string
): MovieRecognitionResult | null {
    const extension = extname(filePath);

    if (!VIDEO_EXTENSIONS.has(extension.toLowerCase())) {
        return null;
    }

    const filename = basename(filePath, extension);

    const normalized = filename
        .replace(/[._]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    // TV episodes are handled by a separate recognizer
    if (EPISODE_PATTERN.test(normalized)) {
        return null;
    }

    // Remove technical information such as 1080p or BluRay
    const suffixIndex = normalized.search(TECHNICAL_SUFFIX);

    const candidate = suffixIndex >= 0
        ? normalized.slice(0, suffixIndex).trim()
        : normalized;

    let result: MovieRecognitionResult | null = null;

    const years = candidate.matchAll(
        /(?<![\p{L}\p{N}])((?:18|19|20)\d{2})(?![\p{L}\p{N}])/gu
    );

    const maxYear = new Date().getFullYear() + 1;

    for (const match of years) {
        if (match.index === undefined) {
            continue;
        }

        const year = Number(match[1]);

        if (year < 1888 || year > maxYear) {
            continue;
        }

        const before = candidate.slice(0, match.index);
        const after = candidate.slice(match.index + 4);

        const title = cleanTitle(before);

        if (!title) {
            continue;
        }

        const tail = after
            .replace(/^[\s)\]-]+/, "")
            .trim();

        const markedYear =
            /[([]\s*$/.test(before) &&
            /^\s*[)\]]/.test(after);

        if (
            tail &&
            !markedYear &&
            !RELEASE_SUFFIX.test(tail)
        ) {
            continue;
        }

        result = {
            title,
            releaseYear: year
        };
    }

    if (result) {
        return result;
    }

    // A movie can also be recognized without a release year
    const title = cleanTitle(candidate);

    if (!title || !/[\p{L}\p{N}]/u.test(title)) {
        return null;
    }

    return {
        title,
        releaseYear: null
    };
}

// Recognize and associate a movie file
export function recognizeMovieFile(
    fileId: number
): number | null {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new Error("Media file not found");
    }

    // Preserve an existing media association
    if (file.mediaId !== null) {
        return null;
    }

    const movie = recognizeMovie(file.relativePath);

    if (!movie) {
        return null;
    }

    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        let mediaId = movie.releaseYear !== null
            ? findMovieId(movie.title, movie.releaseYear)
            : null;

        if (mediaId === null) {
            mediaId = createMedia({
                type: "movie",
                title: movie.title,
                ...(movie.releaseYear !== null
                    ? { releaseYear: movie.releaseYear }
                    : {})
            });
        }

        associateMediaFile(fileId, mediaId);

        if (getMediaFileById(fileId)?.mediaId !== mediaId) {
            throw new Error("Media file association failed");
        }

        db.exec("COMMIT");

        return mediaId;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

// Recognize unassociated movie files from a media source
export function recognizeMoviesForSource(
    sourceId: number
): RecognitionSummary {
    const files = getMediaFilesBySource(sourceId);

    const summary: RecognitionSummary = {
        recognized: 0,
        skipped: 0,
        failed: 0,
        mediaIds: []
    };

    const mediaIds = new Set<number>();

    for (const file of files) {
        if (file.mediaId !== null) {
            continue;
        }

        try {
            const mediaId = recognizeMovieFile(file.id);

            if (mediaId === null) {
                summary.skipped++;
                continue;
            }

            summary.recognized++;
            mediaIds.add(mediaId);
        } catch {
            summary.failed++;

            console.error(
                `Movie recognition failed for file ${file.id}`
            );
        }
    }

    summary.mediaIds = [...mediaIds];

    return summary;
}