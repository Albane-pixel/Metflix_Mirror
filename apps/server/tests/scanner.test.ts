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
    mkdir,
    writeFile,
    rename,
    unlink,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

let directory: string;
let mediaPath: string;

let database: typeof import("../src/db/database.js");
let scanner: typeof import("../src/library/scanner.js");
let sources: typeof import("../src/library/sources.js");
let repository: typeof import("../src/db/mediaFileRepository.js");

beforeEach(async () => {
    vi.resetModules();

    directory = await mkdtemp(join(tmpdir(), "metflix-scan-"));
    mediaPath = join(directory, "media");

    await mkdir(mediaPath);

    vi.stubEnv(
        "DATABASE_PATH",
        join(directory, "metflix.sqlite")
    );

    database = await import("../src/db/database.js");
    scanner = await import("../src/library/scanner.js");
    sources = await import("../src/library/sources.js");
    repository = await import("../src/db/mediaFileRepository.js");

    database.initializeDatabase();
});

afterEach(async () => {
    try {
        database?.closeDatabase();
    } finally {
        vi.unstubAllEnvs();

        await rm(directory, {
            recursive: true,
            force: true
        });
    }
});

describe("Media scanner", () => {
    it("should recursively scan supported media files", async () => {
        await mkdir(join(mediaPath, "Series"));

        await writeFile(join(mediaPath, "Movie.mkv"), "movie");
        await writeFile(join(mediaPath, "Music.mp3"), "music");
        await writeFile(join(mediaPath, "README.txt"), "text");

        await writeFile(
            join(mediaPath, "Series", "Episode.MP4"),
            "episode"
        );

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        const result = await scanner.scanSource(source.id);

        expect(result.filesAdded).toBe(3);

        const files = repository.getMediaFilesBySource(source.id);

        expect(files.map(file => file.relativePath)).toEqual(
            expect.arrayContaining([
                "Movie.mkv",
                "Music.mp3",
                "Series/Episode.MP4"
            ])
        );

        expect(files).toHaveLength(3);
    });

    it("should detect added, modified, removed and unchanged files", async () => {
        await writeFile(join(mediaPath, "unchanged.mkv"), "unchanged");
        await writeFile(join(mediaPath, "modified.mp4"), "original");
        await writeFile(join(mediaPath, "removed.mp3"), "removed");

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        await scanner.scanSource(source.id);

        await writeFile(
            join(mediaPath, "modified.mp4"),
            "modified content"
        );

        await writeFile(join(mediaPath, "added.webm"), "new file");

        await unlink(join(mediaPath, "removed.mp3"));

        const result = await scanner.scanSource(source.id);

        expect(result).toMatchObject({
            filesDetected: 3,
            filesAdded: 1,
            filesModified: 1,
            filesRemoved: 1,
            filesUnchanged: 1
        });

        expect(result.changedFileIds).toHaveLength(2);
    });

    it("should preserve existing files when a source becomes inaccessible", async () => {
        await writeFile(join(mediaPath, "Movie.mkv"), "movie");

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const previousFiles = repository.getMediaFilesBySource(
            source.id
        );

        await rename(mediaPath, mediaPath + "-offline");

        await expect(
            scanner.scanSource(source.id)
        ).rejects.toMatchObject({
            code: "SCAN_INCOMPLETE"
        });

        expect(
            repository.getMediaFilesBySource(source.id)
        ).toEqual(previousFiles);
    });

    it("should require confirmation when a source becomes empty", async () => {
        await writeFile(join(mediaPath, "Movie.mkv"), "movie");

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        await scanner.scanSource(source.id);

        await unlink(join(mediaPath, "Movie.mkv"));

        await expect(
            scanner.scanSource(source.id)
        ).rejects.toMatchObject({
            code: "EMPTY_SOURCE_CONFIRMATION_REQUIRED"
        });

        expect(
            repository.getMediaFilesBySource(source.id)
        ).toHaveLength(1);

        const result = await scanner.scanSource(
            source.id,
            undefined,
            { confirmEmptySource: true }
        );

        expect(result.filesRemoved).toBe(1);

        expect(
            repository.getMediaFilesBySource(source.id)
        ).toHaveLength(0);
    });

    it("should prevent concurrent scans of the same source", async () => {
        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        const firstScan = scanner.scanSource(source.id);

        try {
            await expect(
                scanner.scanSource(source.id)
            ).rejects.toMatchObject({
                code: "SCAN_IN_PROGRESS"
            });
        } finally {
            await firstScan;
        }
    });

    it("should reject scans of nonexistent sources", async () => {
        await expect(
            scanner.scanSource(999999)
        ).rejects.toMatchObject({
            code: "SOURCE_NOT_FOUND"
        });
    });

    it("should roll back incomplete database writes", async () => {
        await writeFile(join(mediaPath, "Movie1.mkv"), "movie1");
        await writeFile(join(mediaPath, "Movie2.mkv"), "movie2");

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        database.getDatabase().exec(`
            CREATE TEMP TRIGGER fail_scan
            BEFORE INSERT ON media_files
            WHEN (
                SELECT COUNT(*)
                FROM media_files
                WHERE source_id = NEW.source_id
            ) >= 1
            BEGIN
                SELECT RAISE(ABORT, 'Forced test failure');
            END;
        `);

        await expect(
            scanner.scanSource(source.id)
        ).rejects.toMatchObject({
            code: "SCAN_PERSISTENCE_FAILED"
        });

        expect(
            repository.getMediaFilesBySource(source.id)
        ).toHaveLength(0);
    });
});