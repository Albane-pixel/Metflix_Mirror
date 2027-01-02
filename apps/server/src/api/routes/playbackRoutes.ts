/**
 * Expose les endpoints REST de gestion de la progression de lecture.
 * Permet au lecteur multimédia de sauvegarder, récupérer
 * et réinitialiser la position de lecture d'un fichier.
 */

import { Router } from "express";

import type {
    Request,
    Response,
    NextFunction
} from "express";

import {
    getPlaybackProgress,
    savePlaybackProgress,
    resetPlaybackProgress,
    PlaybackProgressError
} from "../../streaming/playbackProgressService.js";

const router = Router();

// Validate the media file identifier
function getFileId(
    req: Request,
    res: Response
): number | null {
    const value = req.params.fileId;

    if (
        typeof value !== "string" ||
        !/^[1-9]\d*$/.test(value) ||
        !Number.isSafeInteger(Number(value))
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid media file ID"
        });

        return null;
    }

    return Number(value);
}

// Handle playback progress errors
function handlePlaybackError(
    error: unknown,
    res: Response,
    next: NextFunction
): void {
    if (error instanceof PlaybackProgressError) {
        res.status(error.status).json({
            error: "Playback progress error",
            message: error.message
        });

        return;
    }

    next(error);
}

// Retrieve the current playback progress
router.get("/:fileId/progress", (req, res, next) => {
    const fileId = getFileId(req, res);

    if (fileId === null) {
        return;
    }

    try {
        const progress = getPlaybackProgress(
            fileId
        );

        res.status(200).json(progress);
    } catch (error) {
        handlePlaybackError(error, res, next);
    }
});

// Save the current playback progress
router.put("/:fileId/progress", (req, res, next) => {
    const fileId = getFileId(req, res);

    if (fileId === null) {
        return;
    }

    try {
        const progress = savePlaybackProgress(
            fileId,
            req.body
        );

        res.status(200).json(progress);
    } catch (error) {
        handlePlaybackError(error, res, next);
    }
});

// Reset playback progress
router.delete("/:fileId/progress", (req, res, next) => {
    const fileId = getFileId(req, res);

    if (fileId === null) {
        return;
    }

    try {
        resetPlaybackProgress(fileId);

        res.status(204).end();
    } catch (error) {
        handlePlaybackError(error, res, next);
    }
});

export default router;