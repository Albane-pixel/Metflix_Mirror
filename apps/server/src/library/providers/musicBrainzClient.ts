/**
 * Recherche les albums musicaux dans MusicBrainz.
 * Récupère leurs pochettes via Cover Art Archive et respecte
 * les limites de requêtes imposées par MusicBrainz.
 */

import { setTimeout as delay } from "node:timers/promises";
import { requestWithRetry } from "./metadataHttpClient.js";

const MUSICBRAINZ_API_URL = "https://musicbrainz.org/ws/2";
const COVER_ART_API_URL = "https://coverartarchive.org";

const REQUEST_INTERVAL = 1100;

export interface MusicBrainzMetadata {
    provider: "musicbrainz";
    externalId: string;
    type: "album";
    title: string;
    artist: string;
    overview: null;
    releaseDate: string | null;
    runtimeMinutes: null;
    posterUrl: string | null;
    backdropUrl: null;
    genres: string[];
    cast: string[];
    coverArtStatus:
        | "available"
        | "not_found"
        | "unavailable";
}

export interface MusicBrainzCandidate {
    provider: "musicbrainz";
    externalId: string;
    type: "album";
    title: string;
    artist: string;
    releaseDate: string | null;
}

interface ArtistCredit {
    name: string;
    joinphrase?: string;

    artist?: {
        name: string;
    };
}

interface ReleaseGroup {
    id: string;
    title: string;
    "first-release-date"?: string;
    "artist-credit"?: ArtistCredit[];
}

interface MusicBrainzSearchResponse {
    "release-groups": ReleaseGroup[];
}

export class MusicBrainzError extends Error {
    constructor(
        message: string,
        public readonly status: number | null = null
    ) {
        super(message);
        this.name = "MusicBrainzError";
    }
}

// Shared request queue to respect MusicBrainz rate limits
let requestQueue: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function scheduleRequest<T>(
    operation: () => Promise<T>
): Promise<T> {
    const result = requestQueue.then(async () => {
        const waitingTime = Math.max(
            0,
            lastRequestAt + REQUEST_INTERVAL - Date.now()
        );

        await delay(waitingTime);

        lastRequestAt = Date.now();

        return operation();
    });

    requestQueue = result.then(
        () => undefined,
        () => undefined
    );

    return result;
}

function normalizeText(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

function escapeQuery(value: string): string {
    return value
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
}

function getArtistName(group: ReleaseGroup): string {
    return (group["artist-credit"] ?? [])
        .map(credit =>
            `${credit.name ?? credit.artist?.name ?? ""}` +
            `${credit.joinphrase ?? ""}`
        )
        .join("")
        .trim();
}

function isValidMbid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(value);
}

export class MusicBrainzClient {
    private readonly userAgent: string;

    constructor(contact: string) {
        const contactValue = contact.trim();

        if (!contactValue || /[\r\n]/.test(contactValue)) {
            throw new MusicBrainzError(
                "MusicBrainz contact information is missing or invalid"
            );
        }

        this.userAgent = `Metflix/0.1.0 (${contactValue})`;
    }

    // Send rate-limited requests with bounded retries
    private async request<T>(url: URL): Promise<T> {
        let response: Response;

        try {
            response = await requestWithRetry(
                () => scheduleRequest(
                    () => fetch(url, {
                        headers: {
                            "User-Agent": this.userAgent,
                            Accept: "application/json"
                        },
                        signal: AbortSignal.timeout(10000),
                        redirect: "error"
                    })
                )
            );
        } catch {
            throw new MusicBrainzError(
                "Unable to connect to MusicBrainz"
            );
        }

        if (!response.ok) {
            throw new MusicBrainzError(
                `MusicBrainz request failed: HTTP ${response.status}`,
                response.status
            );
        }

        try {
            return await response.json() as T;
        } catch {
            throw new MusicBrainzError(
                "Invalid MusicBrainz response"
            );
        }
    }

    // Check whether a front cover exists
    private async getCoverArt(
        releaseGroupId: string
    ): Promise<string | null> {
        if (!isValidMbid(releaseGroupId)) {
            throw new MusicBrainzError(
                "Invalid MusicBrainz identifier"
            );
        }

        const url =
            `${COVER_ART_API_URL}/release-group/${releaseGroupId}/front`;

        let response: Response;

        try {
            response = await fetch(url, {
                method: "HEAD",
                headers: {
                    "User-Agent": this.userAgent
                },
                signal: AbortSignal.timeout(10000),
                redirect: "manual"
            });
        } catch {
            throw new MusicBrainzError(
                "Unable to connect to Cover Art Archive"
            );
        }

        if (response.status === 404) {
            return null;
        }

        if (response.ok || response.status === 307) {
            return url;
        }

        throw new MusicBrainzError(
            `Cover Art Archive request failed: HTTP ${response.status}`,
            response.status
        );
    }

    public async searchAlbumCandidates(
        title: string,
        artist: string | null = null,
        releaseYear: number | null = null
    ): Promise<MusicBrainzCandidate[]> {
        if (!title.trim()) {
            return [];
        }

        const url = new URL(
            `${MUSICBRAINZ_API_URL}/release-group`
        );

        let query = `releasegroup:"${escapeQuery(title)}"`;

        if (artist?.trim()) {
            query += ` AND artist:"${escapeQuery(artist)}"`;
        }

        url.searchParams.set("query", query);
        url.searchParams.set("fmt", "json");
        url.searchParams.set("limit", "25");

        const response =
            await this.request<MusicBrainzSearchResponse>(url);

        if (!Array.isArray(response["release-groups"])) {
            throw new MusicBrainzError(
                "Invalid MusicBrainz search response"
            );
        }

        const candidates = new Map<string, MusicBrainzCandidate>();

        for (const group of response["release-groups"]) {
            if (!isValidMbid(group.id) || !group.title) {
                continue;
            }

            if (
                releaseYear !== null &&
                group["first-release-date"]?.slice(0, 4)
                    !== String(releaseYear)
            ) {
                continue;
            }

            candidates.set(group.id, {
                provider: "musicbrainz",
                externalId: group.id,
                type: "album",
                title: group.title,
                artist: getArtistName(group) || "Unknown Artist",
                releaseDate: group["first-release-date"] || null
            });
        }

        return [...candidates.values()];
    }

    public async getAlbumDetails(
        externalId: string
    ): Promise<MusicBrainzMetadata> {
        if (!isValidMbid(externalId)) {
            throw new MusicBrainzError(
                "Invalid MusicBrainz identifier"
            );
        }

        const url = new URL(
            `${MUSICBRAINZ_API_URL}/release-group/${externalId}`
        );

        url.searchParams.set("fmt", "json");
        url.searchParams.set("inc", "artist-credits");

        const album = await this.request<ReleaseGroup>(url);

        if (
            album.id !== externalId ||
            typeof album.title !== "string" ||
            !album.title.trim()
        ) {
            throw new MusicBrainzError(
                "Invalid MusicBrainz album response"
            );
        }

        return this.normalizeAlbum(album);
    }

    // Search for an album and retrieve its metadata
    public async searchAlbum(
        title: string,
        artist: string,
        releaseYear: number | null = null
    ): Promise<MusicBrainzMetadata | null> {
        const expectedTitle = normalizeText(title);
        const expectedArtist = normalizeText(artist);

        if (
            !expectedTitle ||
            !expectedArtist ||
            expectedTitle === "unknown album" ||
            expectedArtist === "unknown artist"
        ) {
            return null;
        }

        const url = new URL(
            `${MUSICBRAINZ_API_URL}/release-group`
        );

        const query =
            `releasegroup:"${escapeQuery(title)}" ` +
            `AND artist:"${escapeQuery(artist)}"`;

        url.searchParams.set("query", query);
        url.searchParams.set("fmt", "json");
        url.searchParams.set("limit", "25");

        const response =
            await this.request<MusicBrainzSearchResponse>(url);

        if (!Array.isArray(response["release-groups"])) {
            throw new MusicBrainzError(
                "Invalid MusicBrainz search response"
            );
        }

        const matches = response["release-groups"].filter(group => {
            if (
                !isValidMbid(group.id) ||
                normalizeText(group.title) !== expectedTitle ||
                normalizeText(getArtistName(group)) !== expectedArtist
            ) {
                return false;
            }

            if (releaseYear !== null) {
                return group["first-release-date"]?.slice(0, 4)
                    === String(releaseYear);
            }

            return true;
        });

        const uniqueMatches = new Map(
            matches.map(group => [group.id, group])
        );

        // Avoid selecting an ambiguous album
        if (uniqueMatches.size !== 1) {
            return null;
        }

        const album = uniqueMatches.values().next().value;

        if (!album) {
            return null;
        }

        return this.normalizeAlbum(album);
    }

    private async normalizeAlbum(
        album: ReleaseGroup
    ): Promise<MusicBrainzMetadata> {
        let posterUrl: string | null = null;

        let coverArtStatus:
            MusicBrainzMetadata["coverArtStatus"] = "not_found";

        try {
            posterUrl = await this.getCoverArt(album.id);

            if (posterUrl !== null) {
                coverArtStatus = "available";
            }
        } catch {
            // Keep album metadata even if cover art is unavailable
            coverArtStatus = "unavailable";
        }

        return {
            provider: "musicbrainz",
            externalId: album.id,
            type: "album",
            title: album.title,
            artist: getArtistName(album),
            overview: null,
            releaseDate: album["first-release-date"] || null,
            runtimeMinutes: null,
            posterUrl,
            backdropUrl: null,
            genres: [],
            cast: [],
            coverArtStatus
        };
    }
}