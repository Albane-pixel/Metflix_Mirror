/**
 * Définit les endpoints REST permettant de déclencher
 * les scans initiaux et incrémentaux des sources multimédias,
 * suivis de la reconnaissance et de l'enrichissement des médias.
 */

import { Router } from "express";

import { scanSource } from "../../library/scanner.js";
import { ScanError } from "../../library/scanErrors.js";
import { getAllSources } from "../../db/sourceRepository.js";

import {
    recognizeSourceMedia
} from "../../library/recognitionService.js";

import {
    enrichSourceMedia,
    MetadataEnrichmentError
} from "../../library/enrichmentService.js";

const router = Router();

const SCAN_ERROR_STATUS = {
    SOURCE_NOT_FOUND: 404,
    SCAN_IN_PROGRESS: 409,
    SCAN_INCOMPLETE: 422,
    EMPTY_SOURCE_CONFIRMATION_REQUIRED: 409,
    SCAN_PERSISTENCE_FAILED: 500
};

async function recognizeAfterScan(sourceId: number) {
    try {
        const recognition = await recognizeSourceMedia(sourceId);

        return {
            status: recognition.failed > 0
                ? "partial"
                : "completed",
            ...recognition
        };
    } catch {
        return {
            status: "failed",
            message: "Media recognition failed"
        };
    }
}

async function enrichAfterScan(sourceId: number) {
    try {
        return await enrichSourceMedia(sourceId);

    } catch (error) {
        if (
            error instanceof MetadataEnrichmentError &&
            error.code === "ENRICHMENT_IN_PROGRESS"
        ) {
            return {
                status: "in_progress",
                message: "Metadata enrichment already in progress"
            };
        }

        return {
            status: "failed",
            message: "Media enrichment failed"
        };
    }
}

// Scan all media sources
router.post("/scan", async (_req, res) => {
    const sources = getAllSources();
    const results = [];

    for (const source of sources) {
        try {
            const result = await scanSource(source.id);

            const recognition = await recognizeAfterScan(
                source.id
            );

            const enrichment = recognition.status === "failed"
                ? {
                    status: "skipped",
                    message: "Media recognition failed"
                }
                : await enrichAfterScan(source.id);

            results.push({
                status: "completed",
                ...result,
                recognition,
                enrichment
            });

        } catch (error) {
            results.push({
                sourceId: source.id,
                status: "failed",
                code: error instanceof ScanError
                    ? error.code
                    : "SCAN_FAILED",
                message: error instanceof ScanError
                    ? error.message
                    : "Unexpected scan error"
            });
        }
    }

    res.status(200).json(results);
});

// Scan a specific media source
router.post("/:id/scan", async (req, res, next) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid source ID"
        });
        return;
    }

    const body: unknown = req.body;

    if (
        body !== undefined &&
        (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            (
                "confirmEmptySource" in body &&
                typeof body.confirmEmptySource !== "boolean"
            )
        )
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid scan options"
        });
        return;
    }

    const confirmEmptySource =
        typeof body === "object" &&
        body !== null &&
        "confirmEmptySource" in body &&
        body.confirmEmptySource === true;

    try {
        const result = await scanSource(
            id,
            undefined,
            { confirmEmptySource }
        );

        const recognition = await recognizeAfterScan(id);

        const enrichment = recognition.status === "failed"
            ? {
                status: "skipped",
                message: "Media recognition failed"
            }
            : await enrichAfterScan(id);

        res.status(200).json({
            ...result,
            recognition,
            enrichment
        });

    } catch (error) {
        if (error instanceof ScanError) {
            res.status(SCAN_ERROR_STATUS[error.code]).json({
                error: error.code,
                message: error.message
            });
            return;
        }

        next(new Error("Media scan failed"));
    }
});

export default router;