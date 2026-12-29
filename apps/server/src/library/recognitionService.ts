/**
 * Coordonne la reconnaissance des films, séries et musiques.
 * Isole les erreurs de chaque fichier, empêche les reconnaissances
 * simultanées d'une même source et retourne un bilan du traitement.
 */

import { getSourceById } from "../db/sourceRepository.js";
import { getMediaFilesBySource } from "../db/mediaFileRepository.js";

import {
    recognizeMovieFile,
    recognizeTvEpisodeFile
} from "./recognizer.js";

import {
    isSupportedAudioFile,
    recognizeMusicFile
} from "./musicRecognizer.js";

export type RecognitionErrorCode =
    | "SOURCE_NOT_FOUND"
    | "RECOGNITION_IN_PROGRESS";

export class RecognitionError extends Error {
    constructor(
        public readonly code: RecognitionErrorCode,
        message: string
    ) {
        super(message);
        this.name = "RecognitionError";
    }
}

export interface RecognitionFailure {
    fileId: number;
    code:
        | "AUDIO_RECOGNITION_FAILED"
        | "VIDEO_RECOGNITION_FAILED";
    message: string;
}

export interface SourceRecognitionSummary {
    recognized: number;
    skipped: number;
    failed: number;
    mediaIds: number[];
    failures: RecognitionFailure[];
}

// Sources currently being processed
const activeRecognitions = new Set<number>();

export async function recognizeSourceMedia(
    sourceId: number,
    keyPath?: string
): Promise<SourceRecognitionSummary> {
    const source = getSourceById(sourceId);

    if (!source) {
        throw new RecognitionError(
            "SOURCE_NOT_FOUND",
            "Media source not found"
        );
    }

    if (activeRecognitions.has(sourceId)) {
        throw new RecognitionError(
            "RECOGNITION_IN_PROGRESS",
            "Recognition already in progress for this source"
        );
    }

    activeRecognitions.add(sourceId);

    const summary: SourceRecognitionSummary = {
        recognized: 0,
        skipped: 0,
        failed: 0,
        mediaIds: [],
        failures: []
    };

    const recognizedMediaIds = new Set<number>();

    try {
        const files = getMediaFilesBySource(sourceId);

        for (const file of files) {

            // Preserve previously recognized media
            if (file.mediaId !== null) {
                summary.skipped++;
                continue;
            }

            const isAudio = isSupportedAudioFile(
                file.relativePath
            );

            try {
                let mediaId: number | null;

                if (isAudio) {
                    mediaId = await recognizeMusicFile(
                        file.id,
                        keyPath
                    );
                } else {
                    mediaId =
                        recognizeTvEpisodeFile(file.id) ??
                        recognizeMovieFile(file.id);
                }

                if (mediaId === null) {
                    summary.skipped++;
                    continue;
                }

                summary.recognized++;

                recognizedMediaIds.add(mediaId);

            } catch {
                summary.failed++;

                const failure: RecognitionFailure = {
                    fileId: file.id,
                    code: isAudio
                        ? "AUDIO_RECOGNITION_FAILED"
                        : "VIDEO_RECOGNITION_FAILED",
                    message: isAudio
                        ? "Unable to recognize audio file"
                        : "Unable to recognize video file"
                };

                summary.failures.push(failure);

                console.error(
                    `Recognition failed for file ${file.id}:`,
                    failure.code
                );
            }
        }

        summary.mediaIds = [...recognizedMediaIds];

        return summary;

    } finally {
        activeRecognitions.delete(sourceId);
    }
}