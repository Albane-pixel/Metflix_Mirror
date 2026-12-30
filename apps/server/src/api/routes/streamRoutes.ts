/**
 * Expose les fichiers multimédias via HTTP.
 * Permet la lecture progressive locale et SMB,
 * ainsi que la navigation dans les vidéos grâce
 * aux requêtes HTTP Range.
 */

import { Router } from "express";

import type {
    Request,
    Response
} from "express";

import { pipeline } from "node:stream/promises";

import {
    withMediaResource,
    parseByteRange,
    StreamError
} from "../../streaming/streamService.js";

import type {
    StreamErrorCode
} from "../../streaming/streamService.js";

const router = Router();

const STREAM_ERROR_STATUS: Record<StreamErrorCode, number> = {
    FILE_NOT_FOUND: 404,
    SOURCE_UNAVAILABLE: 503,
    ACCESS_DENIED: 403,
    INVALID_FILE: 422,
    RANGE_NOT_SATISFIABLE: 416
};

// Stream a media file or return its HTTP headers
async function streamMedia(
    req: Request,
    res: Response
): Promise<void> {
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

        return;
    }

    const fileId = Number(value);

    try {
        await withMediaResource(
            fileId,
            async resource => {
                if (res.destroyed || res.writableEnded) {
                    return;
                }

                const range = parseByteRange(
                    req.method === "HEAD"
                        ? undefined
                        : req.headers.range,
                    resource.sizeBytes
                );

                const start = range?.start ?? 0;

                const end = range?.end
                    ?? resource.sizeBytes - 1;

                const contentLength = range
                    ? end - start + 1
                    : resource.sizeBytes;

                res.status(range ? 206 : 200);

                res.set(
                    "Accept-Ranges",
                    "bytes"
                );

                res.set(
                    "Content-Type",
                    resource.contentType
                );

                res.set(
                    "Content-Length",
                    String(contentLength)
                );

                res.set(
                    "Cache-Control",
                    "private, no-store"
                );

                res.set(
                    "X-Content-Type-Options",
                    "nosniff"
                );

                if (range) {
                    res.set(
                        "Content-Range",
                        `bytes ${start}-${end}/${resource.sizeBytes}`
                    );
                }

                // HEAD requests return headers without file content
                if (
                    req.method === "HEAD" ||
                    contentLength === 0
                ) {
                    res.end();
                    return;
                }

                const stream = resource.createReadStream(
                    start,
                    end
                );

                // Automatically handle backpressure and disconnection
                await pipeline(stream, res);
            }
        );
    } catch (error) {
        // The client may have disconnected during playback
        if (res.destroyed || res.writableEnded) {
            return;
        }

        if (res.headersSent) {
            res.destroy();
            return;
        }

        res.removeHeader("Content-Length");
        res.removeHeader("Content-Type");
        res.removeHeader("Content-Range");

        if (error instanceof StreamError) {
            if (
                error.code === "RANGE_NOT_SATISFIABLE" &&
                error.sizeBytes !== undefined
            ) {
                res.set(
                    "Content-Range",
                    `bytes */${error.sizeBytes}`
                );

                res.set(
                    "Accept-Ranges",
                    "bytes"
                );
            }

            res.status(
                STREAM_ERROR_STATUS[error.code]
            ).json({
                error: error.code,
                message: error.message
            });

            return;
        }

        console.error(
            `Unexpected streaming error for file ${fileId}`
        );

        res.status(500).json({
            error: "STREAM_FAILED",
            message: "Unable to stream the media file"
        });
    }
}

// Retrieve media file information without downloading its content
router.head("/:fileId", streamMedia);

// Stream a complete file or a requested byte range
router.get("/:fileId", streamMedia);

export default router;