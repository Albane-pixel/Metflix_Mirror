/**
 * Définit les endpoints REST de gestion des sources multimédias
 * locales et SMB, permettant au frontend de communiquer
 * avec le backend.
 */

import { Router } from "express";
import type { Response, NextFunction } from "express";
import { isAbsolute } from "node:path";
import { SmbError } from "smb3-client";

import {
    getAllSources,
    getSourceById,
    renameSource,
    deleteSource
} from "../../db/sourceRepository.js";

import { addLocalSource } from "../../library/sources.js";

import {
    addSmbSource,
    parseSmbLocation,
    updateSmbSourceCredentials
} from "../../library/smbSources.js";

import type {
    SmbCredentials
} from "../../library/smbSources.js";

import {
    checkSourceAvailability,
    checkAllSourcesAvailability
} from "../../library/sourceAvailability.js";

const router = Router();

function isObject(
    value: unknown
): value is Record<string, unknown> {
    return typeof value === "object" &&
        value !== null &&
        !Array.isArray(value);
}

function getRequestedSource(value: unknown, res: Response) {
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid source ID"
        });
        return null;
    }

    const source = getSourceById(id);

    if (!source) {
        res.status(404).json({
            error: "Not Found",
            message: "Source not found"
        });
        return null;
    }

    return source;
}

function parseCredentials(
    value: unknown
): SmbCredentials | null {
    if (!isObject(value)) {
        return null;
    }

    if (value.mode === "guest") {
        return { mode: "guest" };
    }

    if (
        value.mode === "authenticated" &&
        typeof value.username === "string" &&
        value.username.trim().length > 0 &&
        typeof value.password === "string" &&
        (value.domain === undefined || typeof value.domain === "string")
    ) {
        return {
            mode: "authenticated",
            username: value.username,
            password: value.password,
            ...(typeof value.domain === "string"
                ? { domain: value.domain }
                : {})
        };
    }

    return null;
}

function handleSourceError(
    error: unknown,
    res: Response,
    next: NextFunction
): void {
    if (
        error instanceof Error &&
        /already exists|UNIQUE constraint failed: sources/i.test(error.message)
    ) {
        res.status(409).json({
            error: "Conflict",
            message: "Source already exists"
        });
        return;
    }

    const code = error instanceof Error && "code" in error
        ? error.code
        : undefined;

    if (
        error instanceof SmbError ||
        [
            "ENOENT",
            "ENOTDIR",
            "EACCES",
            "EPERM",
            "ECONNREFUSED",
            "ECONNRESET",
            "ETIMEDOUT",
            "EHOSTUNREACH",
            "ENOTFOUND"
        ].includes(String(code))
    ) {
        res.status(422).json({
            error: "Unprocessable Content",
            message: "Unable to access the media source"
        });
        return;
    }

    next(new Error("Media source operation failed"));
}

// Retrieve all media sources
router.get("/", (_req, res) => {
    res.status(200).json(getAllSources());
});

// Retrieve a media source by ID
router.get("/:id", (req, res) => {
    const source = getRequestedSource(req.params.id, res);

    if (source) {
        res.status(200).json(source);
    }
});

// Add a media source
router.post("/", async (req, res, next) => {
    const body: unknown = req.body;

    if (
        !isObject(body) ||
        typeof body.name !== "string" ||
        !body.name.trim() ||
        typeof body.location !== "string" ||
        !body.location.trim() ||
        (body.type !== "local" && body.type !== "smb")
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid source information"
        });
        return;
    }

    try {
        if (body.type === "local") {
            if (!isAbsolute(body.location)) {
                res.status(400).json({
                    error: "Bad Request",
                    message: "An absolute local path is required"
                });
                return;
            }

            const source = await addLocalSource(
                body.name,
                body.location
            );

            res.status(201).json(source);
            return;
        }

        const credentials = parseCredentials(body.credentials);

        if (!credentials) {
            res.status(400).json({
                error: "Bad Request",
                message: "Invalid SMB authentication configuration"
            });
            return;
        }

        try {
            parseSmbLocation(body.location);
        } catch {
            res.status(400).json({
                error: "Bad Request",
                message: "Invalid SMB address"
            });
            return;
        }

        const sourceId = await addSmbSource(
            body.name,
            body.location,
            credentials
        );

        res.status(201).json(getSourceById(sourceId));

    } catch (error) {
        handleSourceError(error, res, next);
    }
});

// Rename a media source
router.patch("/:id", (req, res) => {
    const source = getRequestedSource(req.params.id, res);

    if (!source) {
        return;
    }

    const body: unknown = req.body;

    if (
        !isObject(body) ||
        typeof body.name !== "string" ||
        !body.name.trim()
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid source name"
        });
        return;
    }

    renameSource(source.id, body.name.trim());

    res.status(200).json(getSourceById(source.id));
});

// Update SMB credentials
router.put("/:id/credentials", async (req, res, next) => {
    const source = getRequestedSource(req.params.id, res);

    if (!source) {
        return;
    }

    if (source.type !== "smb") {
        res.status(400).json({
            error: "Bad Request",
            message: "Credentials are only supported for SMB sources"
        });
        return;
    }

    const credentials = parseCredentials(req.body);

    if (!credentials) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid SMB authentication configuration"
        });
        return;
    }

    try {
        const updatedSource = await updateSmbSourceCredentials(
            source.id,
            credentials
        );

        res.status(200).json(updatedSource);
    } catch (error) {
        handleSourceError(error, res, next);
    }
});

// Delete a media source
router.delete("/:id", (req, res) => {
    const source = getRequestedSource(req.params.id, res);

    if (!source) {
        return;
    }

    deleteSource(source.id);

    res.status(204).end();
});

// Check all media sources
router.post("/check", async (_req, res, next) => {
    try {
        const results = await checkAllSourcesAvailability();

        res.status(200).json(results);
    } catch {
        next(new Error("Source availability check failed"));
    }
});

// Check a specific media source
router.post("/:id/check", async (req, res, next) => {
    const source = getRequestedSource(req.params.id, res);

    if (!source) {
        return;
    }

    try {
        const result = await checkSourceAvailability(source.id);

        res.status(200).json(result);
    } catch {
        next(new Error("Source availability check failed"));
    }
});

export default router;