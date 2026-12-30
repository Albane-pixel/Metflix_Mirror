/**
 * Gère l'accès et la lecture progressive des fichiers multimédias.
 * Prend en charge les sources locales et SMB, les plages d'octets
 * HTTP et la sécurisation des chemins d'accès aux fichiers.
 *
 * Permet de transmettre les médias sans les charger entièrement
 * en mémoire.
 */

import { constants } from "node:fs";

import {
    open,
    realpath
} from "node:fs/promises";

import type {
    FileHandle
} from "node:fs/promises";

import {
    extname,
    resolve,
    relative,
    isAbsolute,
    sep,
    posix
} from "node:path";

import type {
    Readable
} from "node:stream";

import {
    getMediaFileById
} from "../db/mediaFileRepository.js";

import {
    getSourceById
} from "../db/sourceRepository.js";

import {
    withSmbClient
} from "../library/smbClient.js";

import {
    parseSmbLocation,
    getSmbSourceConnectionOptions
} from "../library/smbSources.js";

export type StreamErrorCode =
    | "FILE_NOT_FOUND"
    | "SOURCE_UNAVAILABLE"
    | "ACCESS_DENIED"
    | "INVALID_FILE"
    | "RANGE_NOT_SATISFIABLE";

export class StreamError extends Error {
    constructor(
        public readonly code: StreamErrorCode,
        message: string,
        public readonly sizeBytes?: number
    ) {
        super(message);
        this.name = "StreamError";
    }
}

export interface ByteRange {
    start: number;
    end: number;
}

export interface StreamResource {
    sizeBytes: number;
    contentType: string;

    createReadStream(
        start: number,
        end: number
    ): Readable;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".avi": "video/x-msvideo",
    ".mov": "video/quicktime",
    ".wmv": "video/x-ms-wmv",
    ".mpeg": "video/mpeg",
    ".mpg": "video/mpeg",
    ".ts": "video/mp2t",
    ".m2ts": "video/mp2t",

    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".opus": "audio/ogg"
};

// Determine the content type from the file extension
export function getMediaContentType(
    filePath: string
): string {
    return MIME_TYPES[extname(filePath).toLowerCase()]
        ?? "application/octet-stream";
}

function validateFileSize(size: number): void {
    if (
        !Number.isSafeInteger(size) ||
        size < 0
    ) {
        throw new StreamError(
            "INVALID_FILE",
            "Invalid media file size"
        );
    }
}

function invalidRange(sizeBytes: number): StreamError {
    return new StreamError(
        "RANGE_NOT_SATISFIABLE",
        "Requested byte range is not satisfiable",
        sizeBytes
    );
}

// Parse a single HTTP byte range
export function parseByteRange(
    header: string | undefined,
    sizeBytes: number
): ByteRange | null {
    validateFileSize(sizeBytes);

    if (header === undefined) {
        return null;
    }

    if (sizeBytes === 0) {
        throw invalidRange(sizeBytes);
    }

    const match = /^bytes=(\d*)-(\d*)$/i.exec(
        header.trim()
    );

    const first = match?.[1];
    const last = match?.[2];

    if (
        first === undefined ||
        last === undefined ||
        (!first && !last)
    ) {
        throw invalidRange(sizeBytes);
    }

    const size = BigInt(sizeBytes);

    // Suffix range: bytes=-500
    if (!first) {
        const suffixLength = BigInt(last);

        if (suffixLength === 0n) {
            throw invalidRange(sizeBytes);
        }

        const start = suffixLength >= size
            ? 0n
            : size - suffixLength;

        return {
            start: Number(start),
            end: sizeBytes - 1
        };
    }

    // Standard or open-ended range
    const start = BigInt(first);

    if (start >= size) {
        throw invalidRange(sizeBytes);
    }

    const requestedEnd = last
        ? BigInt(last)
        : size - 1n;

    if (requestedEnd < start) {
        throw invalidRange(sizeBytes);
    }

    const end = requestedEnd >= size
        ? size - 1n
        : requestedEnd;

    return {
        start: Number(start),
        end: Number(end)
    };
}

// Prevent access outside the configured local source
function isInsideSource(
    root: string,
    target: string
): boolean {
    const path = relative(root, target);

    return (
        path !== "" &&
        path !== ".." &&
        !path.startsWith(`..${sep}`) &&
        !isAbsolute(path)
    );
}

function localFileError(error: unknown): StreamError {
    if (
        typeof error === "object" &&
        error !== null &&
        "code" in error
    ) {
        switch (error.code) {
            case "ENOENT":
            case "ENOTDIR":
                return new StreamError(
                    "FILE_NOT_FOUND",
                    "Media file not found"
                );

            case "EACCES":
            case "EPERM":
            case "ELOOP":
                return new StreamError(
                    "ACCESS_DENIED",
                    "Media file access denied"
                );
        }
    }

    return new StreamError(
        "SOURCE_UNAVAILABLE",
        "Local source is unavailable"
    );
}

// Open a local file and keep its handle alive during streaming
async function withLocalResource<T>(
    sourceLocation: string,
    filePath: string,
    operation: (resource: StreamResource) => Promise<T>
): Promise<T> {
    let root: string;

    try {
        root = await realpath(sourceLocation);
    } catch {
        throw new StreamError(
            "SOURCE_UNAVAILABLE",
            "Local source is unavailable"
        );
    }

    if (isAbsolute(filePath)) {
        throw new StreamError(
            "ACCESS_DENIED",
            "Invalid media file path"
        );
    }

    const requestedPath = resolve(root, filePath);

    if (!isInsideSource(root, requestedPath)) {
        throw new StreamError(
            "ACCESS_DENIED",
            "Media file is outside the source"
        );
    }

    let fullPath: string;

    try {
        fullPath = await realpath(requestedPath);
    } catch (error) {
        throw localFileError(error);
    }

    if (!isInsideSource(root, fullPath)) {
        throw new StreamError(
            "ACCESS_DENIED",
            "Media file is outside the source"
        );
    }

    let handle: FileHandle;

    try {
        handle = await open(
            fullPath,
            constants.O_RDONLY | constants.O_NOFOLLOW
        );
    } catch (error) {
        throw localFileError(error);
    }

    try {
        const stats = await handle.stat();

        if (!stats.isFile()) {
            throw new StreamError(
                "INVALID_FILE",
                "Media path is not a regular file"
            );
        }

        validateFileSize(stats.size);

        return await operation({
            sizeBytes: stats.size,

            contentType: getMediaContentType(filePath),

            createReadStream(start, end) {
                return handle.createReadStream({
                    start,
                    end,
                    autoClose: false
                });
            }
        });
    } finally {
        await handle.close();
    }
}

// Validate a relative SMB path
function validateSmbFilePath(filePath: string): void {
    const segments = filePath.split("/");

    if (
        segments.some(segment =>
            !segment ||
            segment === "." ||
            segment === ".." ||
            /[\\\0:]/.test(segment)
        )
    ) {
        throw new StreamError(
            "ACCESS_DENIED",
            "Invalid SMB media file path"
        );
    }
}

// Convert known SMB errors to safe application errors
function smbFileError(error: unknown): StreamError {
    if (
        typeof error === "object" &&
        error !== null &&
        "status" in error
    ) {
        switch (error.status) {
            case 0xC000000F:
            case 0xC0000034:
            case 0xC000003A:
                return new StreamError(
                    "FILE_NOT_FOUND",
                    "Remote media file not found"
                );

            case 0xC0000022:
                return new StreamError(
                    "ACCESS_DENIED",
                    "Remote media file access denied"
                );
        }
    }

    return new StreamError(
        "SOURCE_UNAVAILABLE",
        "SMB source is unavailable"
    );
}

// Keep the SMB connection alive during streaming
async function withSmbResource<T>(
    sourceId: number,
    sourceLocation: string,
    filePath: string,
    operation: (resource: StreamResource) => Promise<T>
): Promise<T> {
    validateSmbFilePath(filePath);

    try {
        const location = parseSmbLocation(
            sourceLocation
        );

        const options = getSmbSourceConnectionOptions(
            sourceId
        );

        const remotePath = posix.join(
            location.path,
            filePath
        );

        return await withSmbClient(
            options,
            async client => {
                const stats = await client.stat(remotePath);

                if (!stats.isFile) {
                    throw new StreamError(
                        "INVALID_FILE",
                        "Remote media path is not a file"
                    );
                }

                validateFileSize(stats.size);

                return await operation({
                    sizeBytes: stats.size,

                    contentType: getMediaContentType(filePath),

                    createReadStream(start, end) {
                        return client.createReadStream(
                            remotePath,
                            {
                                start: BigInt(start),
                                end: BigInt(end),
                                highWaterMark: 256 * 1024,
                                concurrency: 4
                            }
                        );
                    }
                });
            }
        );
    } catch (error) {
        if (error instanceof StreamError) {
            throw error;
        }

        throw smbFileError(error);
    }
}

// Retrieve and stream an indexed media file
export async function withMediaResource<T>(
    fileId: number,
    operation: (resource: StreamResource) => Promise<T>
): Promise<T> {
    const file = getMediaFileById(fileId);

    if (!file) {
        throw new StreamError(
            "FILE_NOT_FOUND",
            "Media file not found"
        );
    }

    const source = getSourceById(file.sourceId);

    if (!source) {
        throw new StreamError(
            "FILE_NOT_FOUND",
            "Media source not found"
        );
    }

    if (source.type === "local") {
        return withLocalResource(
            source.location,
            file.relativePath,
            operation
        );
    }

    if (source.type === "smb") {
        return withSmbResource(
            source.id,
            source.location,
            file.relativePath,
            operation
        );
    }

    throw new StreamError(
        "SOURCE_UNAVAILABLE",
        "Unsupported media source"
    );
}