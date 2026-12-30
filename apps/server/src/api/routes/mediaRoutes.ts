/**
 * Expose le catalogue multimédia via une API REST.
 * Permet de consulter les médias, leur hiérarchie,
 * leurs statistiques et leurs images mises en cache.
 */

import { Router } from "express";

import type {
    Request,
    Response
} from "express";

import {
    getCatalogOverview,
    getCatalogSummary,
    getCatalogItemById,
    getCatalogChildren
} from "../../library/catalogService.js";

import type {
    CatalogItem
} from "../../library/catalogService.js";

import {
    getCachedArtwork
} from "../../db/metadataRepository.js";

const router = Router();

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

type CatalogCategory =
    | "movies"
    | "series"
    | "albums";

// Prefer local artwork URLs when images are cached
function toResponse(item: CatalogItem) {
    return {
        ...item,

        posterUrl: item.posterCached
            ? `/api/media/${item.mediaId}/artwork/poster`
            : item.posterUrl,

        backdropUrl: item.backdropCached
            ? `/api/media/${item.mediaId}/artwork/backdrop`
            : item.backdropUrl
    };
}

function getMediaId(
    req: Request,
    res: Response
): number | null {
    const value = req.params.id;

    if (
        typeof value !== "string" ||
        !/^[1-9]\d*$/.test(value) ||
        !Number.isSafeInteger(Number(value))
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid media ID"
        });

        return null;
    }

    return Number(value);
}

function parseInteger(
    value: unknown,
    defaultValue: number,
    minimum: number,
    maximum: number
): number | null {
    if (value === undefined) {
        return defaultValue;
    }

    if (
        typeof value !== "string" ||
        !/^\d+$/.test(value)
    ) {
        return null;
    }

    const number = Number(value);

    if (
        !Number.isSafeInteger(number) ||
        number < minimum ||
        number > maximum
    ) {
        return null;
    }

    return number;
}

function sendNotFound(res: Response): void {
    res.status(404).json({
        error: "Not Found",
        message: "Media not found in catalog"
    });
}

// Return a paginated list of media
function sendPaginated(
    req: Request,
    res: Response,
    items: CatalogItem[]
): void {
    const limit = parseInteger(
        req.query.limit,
        DEFAULT_LIMIT,
        1,
        MAX_LIMIT
    );

    const offset = parseInteger(
        req.query.offset,
        0,
        0,
        Number.MAX_SAFE_INTEGER
    );

    if (limit === null || offset === null) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid pagination parameters"
        });

        return;
    }

    res.json({
        items: items
            .slice(offset, offset + limit)
            .map(toResponse),

        total: items.length,
        limit,
        offset
    });
}

function sendCategory(
    req: Request,
    res: Response,
    category: CatalogCategory
): void {
    const catalog = getCatalogOverview();

    sendPaginated(
        req,
        res,
        catalog[category]
    );
}

// Retrieve the entire catalog
router.get("/", (_req, res) => {
    const catalog = getCatalogOverview();

    res.json({
        movies: catalog.movies.map(toResponse),
        series: catalog.series.map(toResponse),
        albums: catalog.albums.map(toResponse),
        summary: catalog.summary
    });
});

// Retrieve catalog statistics
router.get("/summary", (_req, res) => {
    res.json(getCatalogSummary());
});

// Retrieve movies
router.get("/movies", (req, res) => {
    sendCategory(req, res, "movies");
});

// Retrieve TV series
router.get("/series", (req, res) => {
    sendCategory(req, res, "series");
});

// Retrieve albums
router.get("/albums", (req, res) => {
    sendCategory(req, res, "albums");
});

// Retrieve a specific media item
router.get("/:id", (req, res) => {
    const mediaId = getMediaId(req, res);

    if (mediaId === null) {
        return;
    }

    const media = getCatalogItemById(mediaId);

    if (!media) {
        sendNotFound(res);
        return;
    }

    res.json(toResponse(media));
});

// Retrieve seasons, episodes or tracks
router.get("/:id/children", (req, res) => {
    const mediaId = getMediaId(req, res);

    if (mediaId === null) {
        return;
    }

    const children = getCatalogChildren(mediaId);

    if (children === null) {
        sendNotFound(res);
        return;
    }

    sendPaginated(req, res, children);
});

// Serve locally cached artwork
router.get("/:id/artwork/:kind", (req, res) => {
    const mediaId = getMediaId(req, res);

    if (mediaId === null) {
        return;
    }

    const kind = req.params.kind;

    if (
        kind !== "poster" &&
        kind !== "backdrop"
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid artwork kind"
        });

        return;
    }

    const media = getCatalogItemById(mediaId);

    if (!media) {
        sendNotFound(res);
        return;
    }

    const artwork = getCachedArtwork(
        mediaId,
        kind
    );

    if (!artwork) {
        res.status(404).json({
            error: "Not Found",
            message: "Cached artwork not found"
        });

        return;
    }

    res.set("Content-Type", artwork.mimeType);

    res.set("Cache-Control", "private, no-cache");

    res.set("X-Content-Type-Options", "nosniff");

    res.status(200).send(artwork.data);
});

export default router;