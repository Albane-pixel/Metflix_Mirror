/**
 * Construit le catalogue multimédia de Metflix.
 * Organise les films, séries, saisons, épisodes, albums et pistes.
 * Utilise les métadonnées corrigées et conserve les médias
 * dont les sources sont temporairement indisponibles.
 *
 * Permet de rechercher et de filtrer les médias,
 * de consulter les favoris et le statut de visionnage.
 */

import {
    getCatalogMediaRows,
    getCatalogFileRows,
    getCatalogArtworkRows
} from "../db/catalogRepository.js";

import type {
    CatalogMediaType,
    CatalogMediaRow,
    CatalogPlaybackFile,
    CatalogAvailability
} from "../db/catalogRepository.js";

import type {
    ArtworkKind
} from "../db/metadataRepository.js";

import {
    getAllMediaStates
} from "../db/mediaStateRepository.js";

import type {
    MediaState
} from "../db/mediaStateRepository.js";

import {
    getEffectiveMetadata
} from "./metadataCorrectionService.js";

interface CatalogCounts {
    fileCount: number;
    availableFileCount: number;
    unavailableFileCount: number;
    unknownFileCount: number;
    videoCount: number;
    watchedVideoCount: number;
}

interface CatalogNode extends CatalogMediaRow {
    files: CatalogPlaybackFile[];
    children: number[];
    artwork: Set<ArtworkKind>;
}

interface CatalogSnapshot {
    nodes: Map<number, CatalogNode>;
    counts: Map<number, CatalogCounts>;
    states: Map<number, MediaState>;
}

export type CatalogItem =
    ReturnType<typeof getEffectiveMetadata> &
    CatalogCounts & {
        parentId: number | null;
        childCount: number;
        playable: boolean;
        availability: CatalogAvailability;
        posterCached: boolean;
        backdropCached: boolean;
        files: CatalogPlaybackFile[];
        favorite: boolean;
        watched: boolean | null;
    };

export interface CatalogSummary {
    movies: number;
    series: number;
    seasons: number;
    episodes: number;
    albums: number;
    tracks: number;
    playableItems: number;
    files: number;
}

export interface CatalogOverview {
    movies: CatalogItem[];
    series: CatalogItem[];
    albums: CatalogItem[];
    summary: CatalogSummary;
}

export interface CatalogFilters {
    query?: string;
    type?: CatalogMediaType;
    genre?: string;
    artist?: string;
    actor?: string;
    year?: number;
    availability?: CatalogAvailability;
    favorite?: boolean;
    watched?: boolean;
}

const collator = new Intl.Collator("en", {
    numeric: true,
    sensitivity: "base"
});

// Normalize text for case-insensitive and accent-insensitive searches
function normalizeSearchText(
    value: string | null | undefined
): string {
    return (value ?? "")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

// Validate parent-child relationships
function canContain(
    parent: CatalogMediaType,
    child: CatalogMediaType
): boolean {
    return (
        parent === "series" && child === "season"
    ) || (
        parent === "season" && child === "episode"
    ) || (
        parent === "album" && child === "track"
    );
}

// Build a snapshot of the media hierarchy and file availability
function buildCatalogSnapshot(): CatalogSnapshot {
    const nodes = new Map<number, CatalogNode>();

    const counts = new Map<number, CatalogCounts>();

    const states = getAllMediaStates();

    for (const media of getCatalogMediaRows()) {
        nodes.set(media.mediaId, {
            ...media,
            files: [],
            children: [],
            artwork: new Set<ArtworkKind>()
        });
    }

    // Associate files with their media
    for (const row of getCatalogFileRows()) {
        const { mediaId, ...file } = row;

        nodes.get(mediaId)?.files.push(file);
    }

    // Build the media hierarchy
    for (const node of nodes.values()) {
        if (node.parentId === null) {
            continue;
        }

        const parent = nodes.get(node.parentId);

        if (
            parent &&
            canContain(parent.type, node.type)
        ) {
            parent.children.push(node.mediaId);
        }
    }

    // Associate cached artwork
    for (const artwork of getCatalogArtworkRows()) {
        nodes.get(artwork.mediaId)
            ?.artwork.add(artwork.kind);
    }

    // Count files and propagate availability and watched status
    function calculateCounts(
        node: CatalogNode
    ): CatalogCounts {
        const existing = counts.get(node.mediaId);

        if (existing) {
            return existing;
        }

        const isVideo =
            node.files.length > 0 &&
            (
                node.type === "movie" ||
                node.type === "episode"
            );

        const isWatched =
            isVideo &&
            states.get(node.mediaId)?.watched === true;

        const result: CatalogCounts = {
            fileCount: node.files.length,
            availableFileCount: 0,
            unavailableFileCount: 0,
            unknownFileCount: 0,
            videoCount: isVideo ? 1 : 0,
            watchedVideoCount: isWatched ? 1 : 0
        };

        for (const file of node.files) {
            switch (file.availability) {
                case "available":
                    result.availableFileCount++;
                    break;

                case "unavailable":
                    result.unavailableFileCount++;
                    break;

                case "unknown":
                    result.unknownFileCount++;
                    break;
            }
        }

        for (const childId of node.children) {
            const child = nodes.get(childId);

            if (!child) {
                continue;
            }

            const childCounts = calculateCounts(child);

            result.fileCount += childCounts.fileCount;

            result.availableFileCount +=
                childCounts.availableFileCount;

            result.unavailableFileCount +=
                childCounts.unavailableFileCount;

            result.unknownFileCount +=
                childCounts.unknownFileCount;

            result.videoCount +=
                childCounts.videoCount;

            result.watchedVideoCount +=
                childCounts.watchedVideoCount;
        }

        counts.set(node.mediaId, result);

        return result;
    }

    for (const node of nodes.values()) {
        calculateCounts(node);
    }

    return {
        nodes,
        counts,
        states
    };
}

function getAvailability(
    counts: CatalogCounts
): CatalogAvailability {
    if (counts.availableFileCount > 0) {
        return "available";
    }

    if (counts.unknownFileCount > 0) {
        return "unknown";
    }

    return "unavailable";
}

function isVisible(
    snapshot: CatalogSnapshot,
    mediaId: number
): boolean {
    return (
        snapshot.counts.get(mediaId)?.fileCount ?? 0
    ) > 0;
}

// Convert a catalog node to the format used by clients
function toCatalogItem(
    snapshot: CatalogSnapshot,
    node: CatalogNode
): CatalogItem | null {
    const counts = snapshot.counts.get(node.mediaId);

    if (!counts || counts.fileCount === 0) {
        return null;
    }

    const metadata = getEffectiveMetadata(node.mediaId);

    const state = snapshot.states.get(node.mediaId);

    const watched = counts.videoCount > 0
        ? counts.watchedVideoCount === counts.videoCount
        : null;

    return {
        ...metadata,
        ...counts,

        parentId: node.parentId,

        childCount: node.children.filter(
            childId => isVisible(snapshot, childId)
        ).length,

        playable: node.files.length > 0,

        availability: getAvailability(counts),

        posterCached: node.artwork.has("poster"),
        backdropCached: node.artwork.has("backdrop"),

        files: node.files,

        favorite: state?.favorite ?? false,
        watched
    };
}

function compareTitles(
    first: CatalogItem,
    second: CatalogItem
): number {
    return collator.compare(
        first.title,
        second.title
    ) || first.mediaId - second.mediaId;
}

function compareSequence(
    first: CatalogItem,
    second: CatalogItem
): number {
    const firstNumber =
        first.sequenceNumber ?? Infinity;

    const secondNumber =
        second.sequenceNumber ?? Infinity;

    if (firstNumber !== secondNumber) {
        return firstNumber < secondNumber ? -1 : 1;
    }

    return compareTitles(first, second);
}

// Count visible media without counting duplicate files as media
function summarize(
    snapshot: CatalogSnapshot
): CatalogSummary {
    const mediaCounts: Record<CatalogMediaType, number> = {
        movie: 0,
        series: 0,
        season: 0,
        episode: 0,
        album: 0,
        track: 0
    };

    let files = 0;

    for (const node of snapshot.nodes.values()) {
        if (!isVisible(snapshot, node.mediaId)) {
            continue;
        }

        mediaCounts[node.type]++;

        files += node.files.length;
    }

    return {
        movies: mediaCounts.movie,
        series: mediaCounts.series,
        seasons: mediaCounts.season,
        episodes: mediaCounts.episode,
        albums: mediaCounts.album,
        tracks: mediaCounts.track,

        playableItems:
            mediaCounts.movie +
            mediaCounts.episode +
            mediaCounts.track,

        files
    };
}

// Retrieve the main catalog categories
export function getCatalogOverview(): CatalogOverview {
    const snapshot = buildCatalogSnapshot();

    const catalog: CatalogOverview = {
        movies: [],
        series: [],
        albums: [],
        summary: summarize(snapshot)
    };

    for (const node of snapshot.nodes.values()) {
        if (
            node.type !== "movie" &&
            node.type !== "series" &&
            node.type !== "album"
        ) {
            continue;
        }

        const item = toCatalogItem(snapshot, node);

        if (!item) {
            continue;
        }

        switch (node.type) {
            case "movie":
                catalog.movies.push(item);
                break;

            case "series":
                catalog.series.push(item);
                break;

            case "album":
                catalog.albums.push(item);
                break;
        }
    }

    catalog.movies.sort(compareTitles);
    catalog.series.sort(compareTitles);
    catalog.albums.sort(compareTitles);

    return catalog;
}

// Retrieve a specific visible media item
export function getCatalogItemById(
    mediaId: number
): CatalogItem | null {
    const snapshot = buildCatalogSnapshot();

    const node = snapshot.nodes.get(mediaId);

    if (!node) {
        return null;
    }

    return toCatalogItem(snapshot, node);
}

// Retrieve the seasons, episodes or tracks of a parent media item
export function getCatalogChildren(
    mediaId: number
): CatalogItem[] | null {
    const snapshot = buildCatalogSnapshot();

    const parent = snapshot.nodes.get(mediaId);

    if (
        !parent ||
        !isVisible(snapshot, mediaId)
    ) {
        return null;
    }

    const children: CatalogItem[] = [];

    for (const childId of parent.children) {
        const child = snapshot.nodes.get(childId);

        if (!child) {
            continue;
        }

        const item = toCatalogItem(snapshot, child);

        if (item) {
            children.push(item);
        }
    }

    return children.sort(compareSequence);
}

// Retrieve catalog statistics
export function getCatalogSummary(): CatalogSummary {
    return summarize(buildCatalogSnapshot());
}

// Search and filter visible media
export function searchCatalog(
    filters: CatalogFilters = {}
): CatalogItem[] {
    const snapshot = buildCatalogSnapshot();

    const results: CatalogItem[] = [];

    const searchTerms = normalizeSearchText(filters.query)
        .split(" ")
        .filter(Boolean);

    const genre = normalizeSearchText(filters.genre);

    const artist = normalizeSearchText(filters.artist);

    const actor = normalizeSearchText(filters.actor);

    for (const node of snapshot.nodes.values()) {
        if (!isVisible(snapshot, node.mediaId)) {
            continue;
        }

        // Filter by media type
        if (
            filters.type !== undefined &&
            node.type !== filters.type
        ) {
            continue;
        }

        const item = toCatalogItem(snapshot, node);

        if (!item) {
            continue;
        }

        // Filter by availability
        if (
            filters.availability !== undefined &&
            item.availability !== filters.availability
        ) {
            continue;
        }

        // Filter by favorite status
        if (
            filters.favorite !== undefined &&
            item.favorite !== filters.favorite
        ) {
            continue;
        }

        // Filter by watched status
        if (
            filters.watched !== undefined &&
            item.watched !== filters.watched
        ) {
            continue;
        }

        // Prefer the effective release date, including corrections
        const dateYear = /^(\d{4})(?:-|$)/.exec(
            item.releaseDate ?? ""
        );

        const releaseYear = dateYear
            ? Number(dateYear[1])
            : item.releaseYear;

        // Filter by release year
        if (
            filters.year !== undefined &&
            releaseYear !== filters.year
        ) {
            continue;
        }

        // Filter by genre
        if (
            genre &&
            !item.genres.some(
                value => normalizeSearchText(value) === genre
            )
        ) {
            continue;
        }

        // Filter by artist
        if (
            artist &&
            !normalizeSearchText(item.artist).includes(artist)
        ) {
            continue;
        }

        // Filter by actor
        if (
            actor &&
            !item.cast.some(
                value => normalizeSearchText(value).includes(actor)
            )
        ) {
            continue;
        }

        // Search titles, artists, genres and actors
        const searchableFields = [
            item.title,
            item.artist,
            ...item.genres,
            ...item.cast
        ].map(normalizeSearchText);

        const matchesQuery = searchTerms.every(
            term => searchableFields.some(
                field => field.includes(term)
            )
        );

        if (!matchesQuery) {
            continue;
        }

        results.push(item);
    }

    return results.sort(compareTitles);
}