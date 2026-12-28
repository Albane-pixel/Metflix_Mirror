/**
 * Reconnaît les films, séries et épisodes à partir des noms de fichiers.
 * Enregistre les médias reconnus dans SQLite, construit la hiérarchie
 * des séries et associe les médias aux fichiers correspondants.
 */

import { basename, extname } from "node:path";

import { getDatabase } from "../db/database.js";
import { createMedia } from "../db/mediaRepository.js";

import {
    findMovieId,
    findSeriesId,
    findSeasonId,
    findEpisodeId
} from "../db/mediaRecognitionRepository.js";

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
    /\b(?:s(\d{1,3})[\s-]*e(\d{1,4})|(\d{1,3})\s*x\s*(\d{1,4}))(?!\d)/i;

const MULTI_EPISODE_SUFFIX =
    /^(?:[\s-]*[ex]\d{1,4}(?!\d)|\s*-\s*\d{1,4}(?=$|[\s)\]]))/i;

const TECHNICAL_SUFFIX =
    /[\s([]+(?:\d{3,4}p|[248]k|blu[ -]?ray|b[dr]rip|web[ -]?(?:dl|rip)|hdtv|dvdrip|x26[45]|h[ ]?26[45]|hevc|av1|remux|hdr10\+?|hdr)(?=$|[\s)\]])/i;

const RELEASE_SUFFIX =
    /^(?:extended|unrated|remastered|theatrical|proper|repack|director|french|truefrench|multi|vostfr)\b/i;

export interface MovieRecognitionResult {
    title: string;
    releaseYear: number | null;
}

export interface TvEpisodeRecognitionResult {
    seriesTitle: string;
    releaseYear: number | null;
    seasonNumber: number;
    episodeNumber: number;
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

function normalizeFilename(filePath: string): string | null {
    const extension = extname(filePath);

    if (!VIDEO_EXTENSIONS.has(extension.toLowerCase())) {
        return null;
    }

    return basename(filePath, extension)
        .replace(/[._]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

// Recognize a movie from its filename
export function recognizeMovie(
    filePath: string
): MovieRecognitionResult | null {
    const normalized = normalizeFilename(filePath);

    if (!normalized || EPISODE_PATTERN.test(normalized)) {
        return null;
    }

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

    const title = cleanTitle(candidate);

    if (!title || !/[\p{L}\p{N}]/u.test(title)) {
        return null;
    }

    return {
        title,
        releaseYear: null
    };
}

// Recognize a TV episode from its filename
export function recognizeTvEpisode(
    filePath: string
): TvEpisodeRecognitionResult | null {
    const normalized = normalizeFilename(filePath);

    if (!normalized) {
        return null;
    }

    const match = EPISODE_PATTERN.exec(normalized);

    if (!match) {
        return null;
    }

    const seasonNumber = Number(match[1] ?? match[3]);
    const episodeNumber = Number(match[2] ?? match[4]);

    if (
        !Number.isSafeInteger(seasonNumber) ||
        !Number.isSafeInteger(episodeNumber) ||
        seasonNumber < 0 ||
        episodeNumber < 0
    ) {
        return null;
    }

    const tail = normalized.slice(
        match.index + match[0].length
    );

    // A media file currently supports only one episode association
    if (
        MULTI_EPISODE_SUFFIX.test(tail) ||
        EPISODE_PATTERN.test(tail)
    ) {
        return null;
    }

    let seriesTitle = cleanTitle(
        normalized.slice(0, match.index)
    );

    if (!seriesTitle) {
        return null;
    }

    let releaseYear: number | null = null;

    const yearMatch =
        /(?<![\p{L}\p{N}])((?:18|19|20)\d{2})\s*[)\]]?$/u
            .exec(seriesTitle);

    if (yearMatch) {
        const year = Number(yearMatch[1]);

        const titleWithoutYear = cleanTitle(
            seriesTitle.slice(0, yearMatch.index)
        );

        if (
            titleWithoutYear &&
            year >= 1888 &&
            year <= new Date().getFullYear() + 1
        ) {
            seriesTitle = titleWithoutYear;
            releaseYear = year;
        }
    }

    return {
        seriesTitle,
        releaseYear,
        seasonNumber,
        episodeNumber
    };
}

// Associate a recognized media item with a file atomically
function associateRecognizedFile(
    fileId: number,
    resolveMediaId: () => number
): number {
    const db = getDatabase();

    db.exec("BEGIN IMMEDIATE");

    try {
        const mediaId = resolveMediaId();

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

// Recognize and associate a movie file
export function recognizeMovieFile(
    fileId: number
): number | null {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new Error("Media file not found");
    }

    if (file.mediaId !== null) {
        return null;
    }

    const movie = recognizeMovie(file.relativePath);

    if (!movie) {
        return null;
    }

    return associateRecognizedFile(fileId, () => {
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

        return mediaId;
    });
}

// Recognize and associate a TV episode file
export function recognizeTvEpisodeFile(
    fileId: number
): number | null {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new Error("Media file not found");
    }

    if (file.mediaId !== null) {
        return null;
    }

    const episode = recognizeTvEpisode(file.relativePath);

    if (!episode) {
        return null;
    }

    return associateRecognizedFile(fileId, () => {
        // Find or create the TV series
        let seriesId = findSeriesId(
            episode.seriesTitle,
            episode.releaseYear
        );

        if (seriesId === null) {
            seriesId = createMedia({
                type: "series",
                title: episode.seriesTitle,
                ...(episode.releaseYear !== null
                    ? { releaseYear: episode.releaseYear }
                    : {})
            });
        }

        // Find or create the season
        let seasonId = findSeasonId(
            seriesId,
            episode.seasonNumber
        );

        if (seasonId === null) {
            seasonId = createMedia({
                type: "season",
                title: `Season ${episode.seasonNumber}`,
                parentId: seriesId,
                sequenceNumber: episode.seasonNumber
            });
        }

        // Find or create the episode
        let episodeId = findEpisodeId(
            seasonId,
            episode.episodeNumber
        );

        if (episodeId === null) {
            episodeId = createMedia({
                type: "episode",
                title: `Episode ${episode.episodeNumber}`,
                parentId: seasonId,
                sequenceNumber: episode.episodeNumber
            });
        }

        return episodeId;
    });
}

// Recognize unassociated media files from a source
function recognizeFilesForSource(
    sourceId: number,
    recognizeFile: (fileId: number) => number | null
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
            const mediaId = recognizeFile(file.id);

            if (mediaId === null) {
                summary.skipped++;
                continue;
            }

            summary.recognized++;
            mediaIds.add(mediaId);
        } catch {
            summary.failed++;

            console.error(
                `Media recognition failed for file ${file.id}`
            );
        }
    }

    summary.mediaIds = [...mediaIds];

    return summary;
}

// Recognize only movies from a source
export function recognizeMoviesForSource(
    sourceId: number
): RecognitionSummary {
    return recognizeFilesForSource(
        sourceId,
        recognizeMovieFile
    );
}

// Recognize only TV episodes from a source
export function recognizeTvEpisodesForSource(
    sourceId: number
): RecognitionSummary {
    return recognizeFilesForSource(
        sourceId,
        recognizeTvEpisodeFile
    );
}

// Recognize all supported media types from a source
export function recognizeMediaForSource(
    sourceId: number
): RecognitionSummary {
    return recognizeFilesForSource(
        sourceId,
        fileId =>
            recognizeTvEpisodeFile(fileId) ??
            recognizeMovieFile(fileId)
    );
}