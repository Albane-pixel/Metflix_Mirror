/**
 * Expose les opérations de consultation et de correction
 * des métadonnées aux clients HTTP de Metflix.
 */

import { Router } from "express";

import type {
    Request,
    Response,
    RequestHandler
} from "express";

import {
    getEffectiveMetadata,
    searchMetadataCandidates,
    selectMetadataCandidate,
    correctMetadata,
    resetMetadataOverrides,
    resetMetadataSelection,
    MetadataCorrectionError
} from "../../library/metadataCorrectionService.js";

import { enrichMedia } from "../../library/enricher.js";

import {
    TmdbError
} from "../../library/providers/tmdbClient.js";

import {
    MusicBrainzError
} from "../../library/providers/musicBrainzClient.js";

const router = Router();

function parseMediaId(value: unknown): number {
    if (
        typeof value !== "string" ||
        !/^[1-9]\d*$/.test(value) ||
        !Number.isSafeInteger(Number(value))
    ) {
        throw new MetadataCorrectionError(
            "Invalid media identifier",
            400,
            "id"
        );
    }

    return Number(value);
}

function handle(
    handler: (
        req: Request,
        res: Response
    ) => unknown | Promise<unknown>
): RequestHandler {
    return async (req, res, next) => {
        try {
            await handler(req, res);

        } catch (error) {
            if (error instanceof MetadataCorrectionError) {
                res.status(error.status).json({
                    error: "Metadata correction failed",
                    message: error.message,
                    field: error.field
                });

                return;
            }

            if (
                error instanceof TmdbError ||
                error instanceof MusicBrainzError
            ) {
                const status = error.status === 404
                    ? 404
                    : error.status === 429 ||
                        error.status === 503
                        ? 503
                        : 502;

                res.status(status).json({
                    error: "Metadata provider error",
                    message: "Unable to retrieve external metadata"
                });

                return;
            }

            next(error);
        }
    };
}

// Retrieve effective metadata
router.get("/:id/metadata", handle((req, res) => {
    res.json(
        getEffectiveMetadata(
            parseMediaId(req.params.id)
        )
    );
}));

// Search for external metadata candidates
router.get("/:id/metadata/candidates", handle(async (req, res) => {
    const results = await searchMetadataCandidates(
        parseMediaId(req.params.id),
        req.query.query,
        req.query.year,
        req.query.artist
    );

    res.json(results);
}));

// Select an external metadata result
router.put("/:id/metadata/selection", handle(async (req, res) => {
    const body: unknown = req.body;

    if (
        !body ||
        typeof body !== "object" ||
        !("externalId" in body)
    ) {
        throw new MetadataCorrectionError(
            "An external identifier is required",
            400,
            "externalId"
        );
    }

    const result = await selectMetadataCandidate(
        parseMediaId(req.params.id),
        body.externalId
    );

    res.json(result);
}));

// Apply manual metadata corrections
router.patch("/:id/metadata", handle((req, res) => {
    res.json(
        correctMetadata(
            parseMediaId(req.params.id),
            req.body
        )
    );
}));

// Reset manually corrected fields
router.delete("/:id/metadata/overrides", handle((req, res) => {
    res.json(
        resetMetadataOverrides(
            parseMediaId(req.params.id)
        )
    );
}));

// Reset manually selected external identifier
router.delete("/:id/metadata/selection", handle((req, res) => {
    res.json(
        resetMetadataSelection(
            parseMediaId(req.params.id)
        )
    );
}));

// Force a metadata refresh
router.post("/:id/metadata/refresh", handle(async (req, res) => {
    const mediaId = parseMediaId(req.params.id);

    // Check existence before requesting an external provider
    getEffectiveMetadata(mediaId);

    await enrichMedia(
        mediaId,
        undefined,
        {
            forceRefresh: true
        }
    );

    res.json(getEffectiveMetadata(mediaId));
}));

export default router;