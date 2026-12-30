/**
 * Expose les fichiers multimédias via HTTP.
 * Permet la lecture progressive locale et SMB,
 * ainsi que la navigation dans les vidéos grâce
 * aux requêtes HTTP Range.
 *
 * Gère les interruptions de lecture, les timeouts,
 * les erreurs de transmission et l'intégrité du flux.
 */

import { Router } from "express";

import type {
    Request,
    Response
} from "express";

import {
    Readable
} from "node:stream";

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

const STREAM_READ_TIMEOUT = 15000;

const STREAM_ERROR_STATUS: Record<StreamErrorCode, number> = {
    FILE_NOT_FOUND: 404,
    SOURCE_UNAVAILABLE: 503,
    ACCESS_DENIED: 403,
    INVALID_FILE: 422,
    RANGE_NOT_SATISFIABLE: 416
};

// Read the next chunk with a timeout
async function readNextChunk(
    iterator: AsyncIterator<unknown>,
    stream: Readable
): Promise<IteratorResult<unknown>> {
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
        return await Promise.race([
            iterator.next(),

            new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(() => {
                    const error = new StreamError(
                        "SOURCE_UNAVAILABLE",
                        "Media stream read timeout"
                    );

                    stream.destroy(error);

                    reject(error);
                }, STREAM_READ_TIMEOUT);
            })
        ]);
    } finally {
        if (timeout !== undefined) {
            clearTimeout(timeout);
        }
    }
}

// Validate binary data received from the source
function validateChunk(value: unknown): Buffer {
    if (
        !(value instanceof Uint8Array) ||
        value.byteLength === 0
    ) {
        throw new StreamError(
            "SOURCE_UNAVAILABLE",
            "Invalid media stream data"
        );
    }

    return Buffer.isBuffer(value)
        ? value
        : Buffer.from(value);
}

// Verify that the stream sends exactly the requested number of bytes
async function* verifiedChunks(
    iterator: AsyncIterator<unknown>,
    stream: Readable,
    firstChunk: Buffer,
    expectedLength: number
): AsyncGenerator<Buffer> {
    let receivedBytes = firstChunk.length;

    yield firstChunk;

    while (true) {
        const result = await readNextChunk(
            iterator,
            stream
        );

        if (result.done) {
            break;
        }

        const chunk = validateChunk(result.value);

        receivedBytes += chunk.length;

        if (receivedBytes > expectedLength) {
            throw new StreamError(
                "SOURCE_UNAVAILABLE",
                "Media stream exceeds expected length"
            );
        }

        yield chunk;
    }

    if (receivedBytes !== expectedLength) {
        throw new StreamError(
            "SOURCE_UNAVAILABLE",
            "Incomplete media stream"
        );
    }
}

// Transfer the media stream and release resources on interruption
async function transferMedia(
    stream: Readable,
    res: Response,
    expectedLength: number
): Promise<void> {
    const iterator = stream[Symbol.asyncIterator]();

    function disconnect(): void {
        if (!stream.destroyed) {
            stream.destroy();
        }
    }

    res.once("close", disconnect);

    try {
        if (res.destroyed || res.writableEnded) {
            return;
        }

        // Verify that the source can actually provide data
        const first = await readNextChunk(
            iterator,
            stream
        );

        if (first.done) {
            throw new StreamError(
                "SOURCE_UNAVAILABLE",
                "Media stream ended unexpectedly"
            );
        }

        const firstChunk = validateChunk(
            first.value
        );

        if (firstChunk.length > expectedLength) {
            throw new StreamError(
                "SOURCE_UNAVAILABLE",
                "Media stream exceeds expected length"
            );
        }

        if (res.destroyed || res.writableEnded) {
            return;
        }

        const verifiedStream = Readable.from(
            verifiedChunks(
                iterator,
                stream,
                firstChunk,
                expectedLength
            ),
            {
                objectMode: false
            }
        );

        // Handle HTTP backpressure and client disconnection
        await pipeline(verifiedStream, res);
    } catch (error) {
        if (error instanceof StreamError) {
            throw error;
        }

        throw new StreamError(
            "SOURCE_UNAVAILABLE",
            "Unable to read media file"
        );
    } finally {
        res.off("close", disconnect);

        disconnect();

        if (iterator.return) {
            try {
                await iterator.return();
            } catch {
                // Preserve the original streaming error
            }
        }
    }
}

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

                await transferMedia(
                    stream,
                    res,
                    contentLength
                );
            }
        );
    } catch (error) {
        // The client may have disconnected during playback
        if (res.destroyed || res.writableEnded) {
            return;
        }

        // An HTTP response cannot be replaced after streaming starts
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