/**
 * Expose le catalogue multimédia via une API REST.
 * Permet de consulter les médias, leur hiérarchie,
 * leurs statistiques et leurs images mises en cache.
 *
 * Gère la recherche, le filtrage, la pagination,
 * les favoris et le statut de visionnage.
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
    getCatalogChildren,
    searchCatalog
} from "../../library/catalogService.js";

import type {
    CatalogItem,
    CatalogFilters
} from "../../library/catalogService.js";

import type {
    CatalogMediaType,
    CatalogAvailability
} from "../../db/catalogRepository.js";

import {
    getCachedArtwork
} from "../../db/metadataRepository.js";

import {
    setMediaFavorite,
    setMediaWatched
} from "../../db/mediaStateRepository.js";

const router = Router();

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_SEARCH_LENGTH = 200;

const MEDIA_TYPES: readonly CatalogMediaType[] = [
    "movie",
    "series",
    "season",
    "episode",
    "album",
    "track"
];

const AVAILABILITY_VALUES: readonly CatalogAvailability[] = [
    "available",
    "unavailable",
    "unknown"
];

class CatalogFilterError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CatalogFilterError";
    }
}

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

// Validate optional text query parameters
function parseText(
    value: unknown,
    field: string
): string | undefined {
    if (value === undefined) {
        return undefined;
    }

    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > MAX_SEARCH_LENGTH
    ) {
        throw new CatalogFilterError(
            `Invalid ${field} parameter`
        );
    }

    return value.trim();
}

// Validate optional boolean query parameters
function parseBoolean(
    value: unknown,
    field: string
): boolean | undefined {
    if (value === undefined) {
        return undefined;
    }

    if (value === "true") {
        return true;
    }

    if (value === "false") {
        return false;
    }

    throw new CatalogFilterError(
        `Invalid ${field} parameter`
    );
}

// Validate a boolean value from a JSON body
function readBooleanBody(
    req: Request,
    res: Response,
    field: "favorite" | "watched"
): boolean | null {
    const body: unknown = req.body;

    if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body)
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: `Invalid ${field} value`
        });

        return null;
    }

    const values = body as Record<string, unknown>;

    const value = values[field];

    if (typeof value !== "boolean") {
        res.status(400).json({
            error: "Bad Request",
            message: `${field} must be a boolean`
        });

        return null;
    }

    return value;
}

function isMediaType(
    value: string
): value is CatalogMediaType {
    return MEDIA_TYPES.some(type => type === value);
}

function isAvailability(
    value: string
): value is CatalogAvailability {
    return AVAILABILITY_VALUES.some(
        availability => availability === value
    );
}

// Parse and validate catalog filters
function parseCatalogFilters(
    req: Request,
    fixedType?: CatalogMediaType
): CatalogFilters {
    const filters: CatalogFilters = {};

    const query = parseText(req.query.query, "query");
    const genre = parseText(req.query.genre, "genre");
    const artist = parseText(req.query.artist, "artist");
    const actor = parseText(req.query.actor, "actor");

    const type = parseText(req.query.type, "type");

    const availability = parseText(
        req.query.availability,
        "availability"
    );

    const favorite = parseBoolean(
        req.query.favorite,
        "favorite"
    );

    const watched = parseBoolean(
        req.query.watched,
        "watched"
    );

    if (query !== undefined) {
        filters.query = query;
    }

    if (genre !== undefined) {
        filters.genre = genre;
    }

    if (artist !== undefined) {
        filters.artist = artist;
    }

    if (actor !== undefined) {
        filters.actor = actor;
    }

    if (favorite !== undefined) {
        filters.favorite = favorite;
    }

    if (watched !== undefined) {
        filters.watched = watched;
    }

    if (type !== undefined) {
        if (!isMediaType(type)) {
            throw new CatalogFilterError(
                "Invalid media type"
            );
        }

        if (fixedType !== undefined && type !== fixedType) {
            throw new CatalogFilterError(
                "Media type does not match the catalog category"
            );
        }

        filters.type = type;
    }

    if (fixedType !== undefined) {
        filters.type = fixedType;
    }

    if (availability !== undefined) {
        if (!isAvailability(availability)) {
            throw new CatalogFilterError(
                "Invalid availability"
            );
        }

        filters.availability = availability;
    }

    if (req.query.year !== undefined) {
        const year = parseInteger(
            req.query.year,
            0,
            1,
            9999
        );

        if (year === null) {
            throw new CatalogFilterError(
                "Invalid release year"
            );
        }

        filters.year = year;
    }

    return filters;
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

// Search and return filtered catalog results
function sendSearchResults(
    req: Request,
    res: Response,
    fixedType?: CatalogMediaType
): void {
    let filters: CatalogFilters;

    try {
        filters = parseCatalogFilters(req, fixedType);
    } catch (error) {
        if (error instanceof CatalogFilterError) {
            res.status(400).json({
                error: "Bad Request",
                message: error.message
            });

            return;
        }

        throw error;
    }

    const items = searchCatalog(filters);

    sendPaginated(req, res, items);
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

// Search all media types
router.get("/search", (req, res) => {
    sendSearchResults(req, res);
});

// Retrieve and filter movies
router.get("/movies", (req, res) => {
    sendSearchResults(req, res, "movie");
});

// Retrieve and filter TV series
router.get("/series", (req, res) => {
    sendSearchResults(req, res, "series");
});

// Retrieve and filter albums
router.get("/albums", (req, res) => {
    sendSearchResults(req, res, "album");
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

// Update favorite status
router.put("/:id/favorite", (req, res) => {
    const mediaId = getMediaId(req, res);

    if (mediaId === null) {
        return;
    }

    const favorite = readBooleanBody(
        req,
        res,
        "favorite"
    );

    if (favorite === null) {
        return;
    }

    const media = getCatalogItemById(mediaId);

    if (!media) {
        sendNotFound(res);
        return;
    }

    setMediaFavorite(mediaId, favorite);

    res.status(200).json({
        mediaId,
        favorite
    });
});

// Update watched status
router.put("/:id/watched", (req, res) => {
    const mediaId = getMediaId(req, res);

    if (mediaId === null) {
        return;
    }

    const watched = readBooleanBody(
        req,
        res,
        "watched"
    );

    if (watched === null) {
        return;
    }

    const media = getCatalogItemById(mediaId);

    if (!media) {
        sendNotFound(res);
        return;
    }

    if (
        media.type !== "movie" &&
        media.type !== "episode"
    ) {
        res.status(422).json({
            error: "Unprocessable Entity",
            message: "Watched status can only be modified for movies and episodes"
        });

        return;
    }

    setMediaWatched(mediaId, watched);

    res.status(200).json({
        mediaId,
        watched
    });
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