/**
 * Centralise la reconnaissance des médias détectés par le scanner.
 * Sélectionne le mécanisme de reconnaissance adapté à chaque fichier :
 * film, épisode de série ou piste musicale.
 */

import {
    getMediaFilesBySource
} from "../db/mediaFileRepository.js";

import {
    recognizeMovieFile,
    recognizeTvEpisodeFile
} from "./recognizer.js";

import type {
    RecognitionSummary
} from "./recognizer.js";

import {
    isSupportedAudioFile,
    recognizeMusicFile
} from "./musicRecognizer.js";

export async function recognizeSourceMedia(
    sourceId: number,
    keyPath?: string
): Promise<RecognitionSummary> {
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
            let mediaId: number | null;

            if (isSupportedAudioFile(file.relativePath)) {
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