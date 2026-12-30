/**
 * Coordonne l'enrichissement automatique des médias d'une source.
 * Isole les erreurs, évite les doublons et suspend les requêtes
 * vers un fournisseur temporairement indisponible.
 */

import { getSourceById } from "../db/sourceRepository.js";

import {
    getMediaFilesBySource
} from "../db/mediaFileRepository.js";

import {
    getMediaById
} from "../db/mediaRepository.js";

import {
    enrichMediaWithResult,
    getMetadataConfig
} from "./enricher.js";

import type {
    MetadataConfig
} from "./enricher.js";

import {
    TmdbError
} from "./providers/tmdbClient.js";

import {
    MusicBrainzError
} from "./providers/musicBrainzClient.js";

type MetadataProvider = "tmdb" | "musicbrainz";

export class MetadataEnrichmentError extends Error {
    constructor(
        public readonly code:
            | "SOURCE_NOT_FOUND"
            | "ENRICHMENT_IN_PROGRESS",
        message: string
    ) {
        super(message);
        this.name = "MetadataEnrichmentError";
    }
}

export interface EnrichmentIssue {
    mediaId: number;
    provider: MetadataProvider;
    code:
        | "PROVIDER_UNAVAILABLE"
        | "PROVIDER_ERROR"
        | "ENRICHMENT_FAILED";
    httpStatus: number | null;
    message: string;
}

export interface SourceEnrichmentSummary {
    status: "completed" | "partial";
    sourceId: number;
    total: number;
    enriched: number;
    cached: number;
    stale: number;
    notFound: number;
    skipped: number;
    failed: number;
    deferred: number;
    issues: EnrichmentIssue[];
}

const activeEnrichments = new Set<number>();

// Collect media and their parents in hierarchical order
function collectMediaIds(sourceId: number): number[] {
    const files = getMediaFilesBySource(sourceId);

    const visited = new Set<number>();
    const mediaIds = new Set<number>();

    function visit(mediaId: number): void {
        if (visited.has(mediaId)) {
            return;
        }

        visited.add(mediaId);

        const media = getMediaById(mediaId);

        if (!media) {
            return;
        }

        if (media.parentId !== null) {
            visit(media.parentId);
        }

        // Tracks already contain metadata extracted from audio tags
        if (media.type !== "track") {
            mediaIds.add(media.id);
        }
    }

    for (const file of files) {
        if (file.mediaId !== null) {
            visit(file.mediaId);
        }
    }

    return [...mediaIds];
}

function isProviderUnavailable(
    status: number | null
): boolean {
    return status === null ||
        status === 401 ||
        status === 403 ||
        status === 429 ||
        status >= 500;
}

export async function enrichSourceMedia(
    sourceId: number,
    config: MetadataConfig = getMetadataConfig()
): Promise<SourceEnrichmentSummary> {
    if (!getSourceById(sourceId)) {
        throw new MetadataEnrichmentError(
            "SOURCE_NOT_FOUND",
            "Media source not found"
        );
    }

    if (activeEnrichments.has(sourceId)) {
        throw new MetadataEnrichmentError(
            "ENRICHMENT_IN_PROGRESS",
            "Metadata enrichment already in progress"
        );
    }

    activeEnrichments.add(sourceId);

    const summary: SourceEnrichmentSummary = {
        status: "completed",
        sourceId,
        total: 0,
        enriched: 0,
        cached: 0,
        stale: 0,
        notFound: 0,
        skipped: 0,
        failed: 0,
        deferred: 0,
        issues: []
    };

    const blockedProviders =
        new Set<MetadataProvider>();

    function registerProviderError(
        mediaId: number,
        provider: MetadataProvider,
        status: number | null
    ): void {
        const unavailable = isProviderUnavailable(status);

        if (unavailable) {
            blockedProviders.add(provider);
        }

        summary.issues.push({
            mediaId,
            provider,
            code: unavailable
                ? "PROVIDER_UNAVAILABLE"
                : "PROVIDER_ERROR",
            httpStatus: status,
            message: unavailable
                ? "Metadata provider is unavailable"
                : "Metadata request failed"
        });
    }

    try {
        const mediaIds = collectMediaIds(sourceId);

        summary.total = mediaIds.length;

        for (const mediaId of mediaIds) {
            const media = getMediaById(mediaId);

            if (!media) {
                summary.skipped++;
                continue;
            }

            const provider: MetadataProvider =
                media.type === "album"
                    ? "musicbrainz"
                    : "tmdb";

            try {
                const result = await enrichMediaWithResult(
                    mediaId,
                    config,
                    {
                        allowExternalRequests:
                            !blockedProviders.has(provider)
                    }
                );

                switch (result.status) {
                    case "enriched":
                        summary.enriched++;
                        break;

                    case "cached":
                        summary.cached++;
                        break;

                    case "stale":
                        summary.stale++;
                        break;

                    case "not_found":
                        summary.notFound++;
                        break;

                    case "deferred":
                        summary.deferred++;
                        break;

                    case "skipped":
                    case "superseded":
                        summary.skipped++;
                        break;
                }

                if (result.providerError) {
                    registerProviderError(
                        mediaId,
                        provider,
                        result.providerError.status
                    );
                }

            } catch (error) {
                summary.failed++;

                if (
                    error instanceof TmdbError ||
                    error instanceof MusicBrainzError
                ) {
                    registerProviderError(
                        mediaId,
                        provider,
                        error.status
                    );
                } else {
                    summary.issues.push({
                        mediaId,
                        provider,
                        code: "ENRICHMENT_FAILED",
                        httpStatus: null,
                        message: "Media enrichment failed"
                    });
                }
            }
        }

        if (
            summary.failed > 0 ||
            summary.deferred > 0 ||
            summary.stale > 0 ||
            summary.notFound > 0
        ) {
            summary.status = "partial";
        }

        return summary;

    } finally {
        activeEnrichments.delete(sourceId);
    }
}