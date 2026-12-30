/**
 * Vérifie la construction du catalogue multimédia,
 * l'organisation des médias, leur disponibilité,
 * les corrections manuelles et la gestion des fichiers supprimés.
 */

import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach,
    vi
} from "vitest";

import {
    mkdtemp,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
    CatalogAvailability
} from "../src/db/catalogRepository.js";

describe("Media catalog", () => {
    let temporaryDirectory: string;

    let database: typeof import(
        "../src/db/database.js"
    );

    let mediaRepository: typeof import(
        "../src/db/mediaRepository.js"
    );

    let fileRepository: typeof import(
        "../src/db/mediaFileRepository.js"
    );

    let metadataRepository: typeof import(
        "../src/db/metadataRepository.js"
    );

    let correctionService: typeof import(
        "../src/library/metadataCorrectionService.js"
    );

    let catalog: typeof import(
        "../src/library/catalogService.js"
    );

    beforeEach(async () => {
        vi.resetModules();

        temporaryDirectory = await mkdtemp(
            join(tmpdir(), "metflix-catalog-")
        );

        vi.stubEnv(
            "DATABASE_PATH",
            join(temporaryDirectory, "test.db")
        );

        database = await import(
            "../src/db/database.js"
        );

        mediaRepository = await import(
            "../src/db/mediaRepository.js"
        );

        fileRepository = await import(
            "../src/db/mediaFileRepository.js"
        );

        metadataRepository = await import(
            "../src/db/metadataRepository.js"
        );

        correctionService = await import(
            "../src/library/metadataCorrectionService.js"
        );

        catalog = await import(
            "../src/library/catalogService.js"
        );

        database.initializeDatabase();
    });

    afterEach(async () => {
        try {
            database?.closeDatabase();
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();

            await rm(temporaryDirectory, {
                recursive: true,
                force: true
            });
        }
    });

    function createSource(
        name: string,
        status: CatalogAvailability = "available",
        type: "local" | "smb" = "local"
    ): number {
        const location = type === "local"
            ? `/test/${name}`
            : `smb://test-server/${name}`;

        const result = database.getDatabase().prepare(`
            INSERT INTO sources (
                name,
                type,
                location,
                status
            )
            VALUES (?, ?, ?, ?)
        `).run(
            name,
            type,
            location,
            status
        );

        return Number(result.lastInsertRowid);
    }

    function addFile(
        mediaId: number,
        sourceId: number,
        relativePath: string
    ): number {
        const fileId = fileRepository.upsertMediaFile({
            sourceId,
            relativePath,
            sizeBytes: 1000,
            modifiedAtMs: Date.now()
        });

        fileRepository.associateMediaFile(
            fileId,
            mediaId
        );

        return fileId;
    }

    it("should organize movies, series and albums without duplicate media", () => {
        const sourceId = createSource("Main");

        const movieId = mediaRepository.createMedia({
            type: "movie",
            title: "Interstellar",
            releaseYear: 2014
        });

        const seriesId = mediaRepository.createMedia({
            type: "series",
            title: "Test Series"
        });

        const seasonId = mediaRepository.createMedia({
            type: "season",
            title: "Season 1",
            parentId: seriesId,
            sequenceNumber: 1
        });

        const episodeId = mediaRepository.createMedia({
            type: "episode",
            title: "Episode 1",
            parentId: seasonId,
            sequenceNumber: 1
        });

        const albumId = mediaRepository.createMedia({
            type: "album",
            title: "Test Album",
            artist: "Test Artist"
        });

        const trackId = mediaRepository.createMedia({
            type: "track",
            title: "Test Track",
            artist: "Test Artist",
            parentId: albumId,
            sequenceNumber: 1
        });

        addFile(movieId, sourceId, "Interstellar.mkv");
        addFile(movieId, sourceId, "Interstellar.mp4");
        addFile(episodeId, sourceId, "Series.S01E01.mkv");
        addFile(trackId, sourceId, "Test Track.mp3");

        const result = catalog.getCatalogOverview();

        expect(result.movies).toHaveLength(1);
        expect(result.series).toHaveLength(1);
        expect(result.albums).toHaveLength(1);

        expect(result.movies[0]).toMatchObject({
            mediaId: movieId,
            title: "Interstellar",
            playable: true,
            fileCount: 2
        });

        expect(result.series[0]).toMatchObject({
            mediaId: seriesId,
            playable: false,
            fileCount: 1,
            childCount: 1
        });

        expect(result.summary).toEqual({
            movies: 1,
            series: 1,
            seasons: 1,
            episodes: 1,
            albums: 1,
            tracks: 1,
            playableItems: 3,
            files: 4
        });

        expect(
            catalog.getCatalogChildren(seriesId)
                ?.map(item => item.mediaId)
        ).toEqual([seasonId]);

        expect(
            catalog.getCatalogChildren(seasonId)
                ?.map(item => item.mediaId)
        ).toEqual([episodeId]);

        expect(
            catalog.getCatalogChildren(albumId)
                ?.map(item => item.mediaId)
        ).toEqual([trackId]);
    });

    it("should hide media without associated files and empty hierarchies", () => {
        const sourceId = createSource("Main");

        const movieId = mediaRepository.createMedia({
            type: "movie",
            title: "Deleted Movie"
        });

        const seriesId = mediaRepository.createMedia({
            type: "series",
            title: "Empty Series"
        });

        const seasonId = mediaRepository.createMedia({
            type: "season",
            title: "Season 1",
            parentId: seriesId,
            sequenceNumber: 1
        });

        mediaRepository.createMedia({
            type: "episode",
            title: "Episode 1",
            parentId: seasonId,
            sequenceNumber: 1
        });

        const fileId = addFile(
            movieId,
            sourceId,
            "Deleted Movie.mkv"
        );

        expect(
            catalog.getCatalogItemById(movieId)
        ).not.toBeNull();

        fileRepository.deleteMediaFile(fileId);

        expect(
            catalog.getCatalogItemById(movieId)
        ).toBeNull();

        expect(
            catalog.getCatalogItemById(seriesId)
        ).toBeNull();

        const result = catalog.getCatalogOverview();

        expect(result.movies).toHaveLength(0);
        expect(result.series).toHaveLength(0);
        expect(result.albums).toHaveLength(0);

        // Preserve the original media record
        expect(
            mediaRepository.getMediaById(movieId)
        ).not.toBeNull();
    });

    it("should preserve unavailable media and aggregate source availability", () => {
        const localSourceId = createSource(
            "Local",
            "available"
        );

        const smbSourceId = createSource(
            "Network",
            "unavailable",
            "smb"
        );

        const mediaId = mediaRepository.createMedia({
            type: "movie",
            title: "Test Movie"
        });

        addFile(
            mediaId,
            localSourceId,
            "Test Movie.mkv"
        );

        addFile(
            mediaId,
            smbSourceId,
            "Test Movie.mp4"
        );

        expect(
            catalog.getCatalogItemById(mediaId)
        ).toMatchObject({
            availability: "available",
            fileCount: 2,
            availableFileCount: 1,
            unavailableFileCount: 1
        });

        database.getDatabase().prepare(`
            UPDATE sources
            SET status = 'unavailable'
            WHERE id = ?
        `).run(localSourceId);

        expect(
            catalog.getCatalogItemById(mediaId)
        ).toMatchObject({
            availability: "unavailable",
            fileCount: 2,
            availableFileCount: 0,
            unavailableFileCount: 2
        });

        database.getDatabase().prepare(`
            UPDATE sources
            SET status = 'unknown'
            WHERE id = ?
        `).run(smbSourceId);

        expect(
            catalog.getCatalogItemById(mediaId)
        ).toMatchObject({
            availability: "unknown",
            unknownFileCount: 1
        });

        // An unavailable source must not remove media from the catalog
        expect(
            catalog.getCatalogOverview().movies
        ).toHaveLength(1);
    });

    it("should use manual metadata corrections and locally cached artwork without network access", () => {
        const fetchMock = vi.fn<typeof fetch>();

        vi.stubGlobal("fetch", fetchMock);

        const sourceId = createSource("Offline");

        const mediaId = mediaRepository.createMedia({
            type: "movie",
            title: "Original Movie",
            releaseYear: 2020
        });

        addFile(
            mediaId,
            sourceId,
            "Original Movie.mkv"
        );

        const posterUrl =
            "https://image.tmdb.org/t/p/w500/test.png";

        metadataRepository.saveCachedMetadata(
            mediaId,
            {
                provider: "tmdb",
                externalId: 100,
                type: "movie",
                title: "External Movie",
                overview: "External description",
                releaseDate: "2020-01-01",
                runtimeMinutes: 120,
                posterUrl,
                backdropUrl: null,
                genres: ["Drama"],
                cast: ["Test Actor"]
            },
            "en-US"
        );

        const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0c0AAAAASUVORK5CYII=",
            "base64"
        );

        metadataRepository.saveCachedArtwork(
            mediaId,
            "poster",
            posterUrl,
            "image/png",
            image
        );

        correctionService.correctMetadata(mediaId, {
            title: "Corrected Movie",
            overview: "Corrected description"
        });

        const result =
            catalog.getCatalogItemById(mediaId);

        expect(result).toMatchObject({
            title: "Corrected Movie",
            overview: "Corrected description",
            runtimeMinutes: 120,
            posterCached: true,
            backdropCached: false,

            overriddenFields: [
                "title",
                "overview"
            ]
        });

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("should sort child media by their manually corrected sequence numbers", () => {
        const sourceId = createSource("Music");

        const albumId = mediaRepository.createMedia({
            type: "album",
            title: "Test Album"
        });

        const secondTrackId = mediaRepository.createMedia({
            type: "track",
            title: "Second Track",
            parentId: albumId,
            sequenceNumber: 2
        });

        const firstTrackId = mediaRepository.createMedia({
            type: "track",
            title: "First Track",
            parentId: albumId,
            sequenceNumber: 1
        });

        addFile(
            secondTrackId,
            sourceId,
            "Second Track.mp3"
        );

        addFile(
            firstTrackId,
            sourceId,
            "First Track.mp3"
        );

        expect(
            catalog.getCatalogChildren(albumId)
                ?.map(item => item.mediaId)
        ).toEqual([
            firstTrackId,
            secondTrackId
        ]);

        correctionService.correctMetadata(firstTrackId, {
            sequenceNumber: 3
        });

        expect(
            catalog.getCatalogChildren(albumId)
                ?.map(item => item.mediaId)
        ).toEqual([
            secondTrackId,
            firstTrackId
        ]);
    });
});