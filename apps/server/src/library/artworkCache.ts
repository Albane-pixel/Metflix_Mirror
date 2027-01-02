/**
 * Télécharge les affiches, pochettes et images de fond.
 * Vérifie les URL, les formats et la taille des images avant
 * de les enregistrer dans le cache SQLite pour un usage hors ligne.
 */

import {
    getCachedArtwork,
    saveCachedArtwork
} from "../db/metadataRepository.js";

import type {
    ArtworkKind,
    ArtworkMimeType
} from "../db/metadataRepository.js";

import type {
    ExternalMetadata
} from "./enricher.js";

const MAX_ARTWORK_SIZE = 8 * 1024 * 1024;

const MAX_REDIRECTS = 5;

const ARTWORK_CACHE_DURATION =
    7 * 24 * 60 * 60 * 1000;

interface DownloadedArtwork {
    data: Buffer;
    mimeType: ArtworkMimeType;
}

function isAllowedUrl(url: URL): boolean {
    const allowedHost =
        url.hostname === "image.tmdb.org" ||
        url.hostname === "coverartarchive.org" ||
        url.hostname === "archive.org" ||
        url.hostname.endsWith(".archive.org");

    return url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        allowedHost;
}

async function downloadArtwork(
    sourceUrl: string
): Promise<DownloadedArtwork> {
    let url = new URL(sourceUrl);

    const signal = AbortSignal.timeout(15000);

    let response: Response | undefined;

    for (
        let redirects = 0;
        redirects <= MAX_REDIRECTS;
        redirects++
    ) {
        if (!isAllowedUrl(url)) {
            throw new Error("Artwork URL is not allowed");
        }

        response = await fetch(url, {
            headers: {
                Accept: "image/jpeg,image/png,image/webp"
            },
            signal,
            redirect: "manual"
        });

        if (
            [301, 302, 303, 307, 308].includes(
                response.status
            )
        ) {
            const location = response.headers.get("location");

            await response.body?.cancel();

            if (!location || redirects === MAX_REDIRECTS) {
                throw new Error("Invalid artwork redirect");
            }

            url = new URL(location, url);

            // Require HTTPS, including after redirection
            if (url.protocol === "http:") {
                url.protocol = "https:";
            }

            continue;
        }

        break;
    }

    if (!response || !response.ok) {
        await response?.body?.cancel();

        throw new Error("Artwork download failed");
    }

    const mimeType = response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();

    if (
        mimeType !== "image/jpeg" &&
        mimeType !== "image/png" &&
        mimeType !== "image/webp"
    ) {
        await response.body?.cancel();

        throw new Error("Unsupported artwork format");
    }

    const contentLength = Number(
        response.headers.get("content-length")
    );

    if (contentLength > MAX_ARTWORK_SIZE) {
        await response.body?.cancel();

        throw new Error("Artwork exceeds maximum size");
    }

    if (!response.body) {
        throw new Error("Artwork response has no content");
    }

    const reader = response.body.getReader();

    const chunks: Uint8Array[] = [];

    let totalSize = 0;
    let completed = false;

    try {
        while (true) {
            const { done, value } = await reader.read();

            if (done) {
                completed = true;
                break;
            }

            totalSize += value.byteLength;

            if (totalSize > MAX_ARTWORK_SIZE) {
                throw new Error("Artwork exceeds maximum size");
            }

            chunks.push(value);
        }
    } finally {
        if (!completed) {
            await reader.cancel().catch(() => undefined);
        }

        reader.releaseLock();
    }

    if (totalSize === 0) {
        throw new Error("Artwork is empty");
    }

    return {
        data: Buffer.concat(chunks, totalSize),
        mimeType
    };
}

async function cacheArtwork(
    mediaId: number,
    kind: ArtworkKind,
    sourceUrl: string | null,
    forceRefresh: boolean
): Promise<void> {
    if (!sourceUrl) {
        return;
    }

    const existing = getCachedArtwork(mediaId, kind);

    if (
        existing &&
        existing.sourceUrl === sourceUrl &&
        !forceRefresh &&
        Date.now() - existing.fetchedAtMs < ARTWORK_CACHE_DURATION
    ) {
        return;
    }

    let artwork: DownloadedArtwork;

    try {
        artwork = await downloadArtwork(sourceUrl);
    } catch {
        // Keep metadata and any existing valid artwork
        console.warn(
            `Unable to cache ${kind} for media ${mediaId}`
        );

        return;
    }

    saveCachedArtwork(
        mediaId,
        kind,
        sourceUrl,
        artwork.mimeType,
        artwork.data
    );
}

// Cache the images associated with a media item
export async function cacheMetadataArtwork(
    mediaId: number,
    metadata: ExternalMetadata,
    forceRefresh = false
): Promise<void> {
    await cacheArtwork(
        mediaId,
        "poster",
        metadata.posterUrl,
        forceRefresh
    );

    await cacheArtwork(
        mediaId,
        "backdrop",
        metadata.backdropUrl,
        forceRefresh
    );
}