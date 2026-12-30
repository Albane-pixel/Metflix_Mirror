/**
 * Vérifie la robustesse du système de reconnaissance des médias.
 * Teste les fichiers invalides, les traitements concurrents,
 * la conservation des données et les transactions SQLite.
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
    mkdir,
    writeFile,
    rm
} from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTaggedWave } from "./fixtures/audioFixture.js";

describe("Media recognition error handling", () => {
    let temporaryDirectory: string;
    let mediaDirectory: string;

    let database: typeof import(
        "../src/db/database.js"
    );

    let sources: typeof import(
        "../src/library/sources.js"
    );

    let scanner: typeof import(
        "../src/library/scanner.js"
    );

    let recognitionService: typeof import(
        "../src/library/recognitionService.js"
    );

    let mediaRepository: typeof import(
        "../src/db/mediaRepository.js"
    );

    let fileRepository: typeof import(
        "../src/db/mediaFileRepository.js"
    );

    beforeEach(async () => {
        vi.resetModules();

        temporaryDirectory = await mkdtemp(
            join(tmpdir(), "metflix-recognition-errors-")
        );

        mediaDirectory = join(
            temporaryDirectory,
            "media"
        );

        await mkdir(mediaDirectory);

        vi.stubEnv(
            "DATABASE_PATH",
            join(temporaryDirectory, "test.db")
        );

        database = await import(
            "../src/db/database.js"
        );

        sources = await import(
            "../src/library/sources.js"
        );

        scanner = await import(
            "../src/library/scanner.js"
        );

        recognitionService = await import(
            "../src/library/recognitionService.js"
        );

        mediaRepository = await import(
            "../src/db/mediaRepository.js"
        );

        fileRepository = await import(
            "../src/db/mediaFileRepository.js"
        );

        database.initializeDatabase();
    });

    afterEach(async () => {
        try {
            database?.closeDatabase();
        } finally {
            vi.unstubAllEnvs();

            await rm(temporaryDirectory, {
                recursive: true,
                force: true
            });
        }
    });

    async function registerAndScanSource(): Promise<number> {
        const source = await sources.addLocalSource(
            "Test Media",
            mediaDirectory
        );

        await scanner.scanSource(source.id);

        return source.id;
    }

    it("should reject recognition of nonexistent sources", async () => {
        await expect(
            recognitionService.recognizeSourceMedia(99999)
        ).rejects.toMatchObject({
            name: "RecognitionError",
            code: "SOURCE_NOT_FOUND"
        });
    });

    it("should continue recognition when a file is invalid", async () => {
        await writeFile(
            join(mediaDirectory, "Interstellar.2014.mkv"),
            ""
        );

        await writeFile(
            join(mediaDirectory, "Valid Track.wav"),
            createTaggedWave({
                title: "Valid Track",
                artist: "Test Artist",
                album: "Test Album",
                trackNumber: 1
            })
        );

        await writeFile(
            join(mediaDirectory, "Invalid.mp3"),
            "This is not an audio file"
        );

        const sourceId = await registerAndScanSource();

        const result =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(result.recognized).toBe(2);
        expect(result.failed).toBe(1);
        expect(result.skipped).toBe(0);
        expect(result.mediaIds).toHaveLength(2);
        expect(result.failures).toHaveLength(1);

        const invalidFile =
            fileRepository.getMediaFilesBySource(sourceId)
                .find(file => file.relativePath === "Invalid.mp3");

        expect(invalidFile).toBeDefined();
        expect(invalidFile?.mediaId).toBeNull();

        expect(result.failures[0]).toMatchObject({
            fileId: invalidFile?.id,
            code: "AUDIO_RECOGNITION_FAILED"
        });
    });

    it("should preserve previously recognized media", async () => {
        await writeFile(
            join(mediaDirectory, "Interstellar.2014.mkv"),
            ""
        );

        const sourceId = await registerAndScanSource();

        const firstResult =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(firstResult.recognized).toBe(1);

        const mediaId = firstResult.mediaIds[0];

        expect(mediaId).toBeDefined();

        if (mediaId === undefined) {
            throw new Error("Recognized media not found");
        }

        // Simulate a manual metadata correction
        database.getDatabase().prepare(`
            UPDATE media_items
            SET title = ?
            WHERE id = ?
        `).run("Corrected Title", mediaId);

        const secondResult =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(secondResult.recognized).toBe(0);
        expect(secondResult.skipped).toBe(1);
        expect(secondResult.failed).toBe(0);

        const media = mediaRepository.getMediaById(mediaId);

        expect(media?.title).toBe("Corrected Title");
    });

    it("should roll back incomplete recognition transactions", async () => {
        await writeFile(
            join(mediaDirectory, "Test.Series.S01E01.mkv"),
            ""
        );

        await writeFile(
            join(mediaDirectory, "Test Track.wav"),
            createTaggedWave({
                title: "Test Track",
                artist: "Test Artist",
                album: "Test Album",
                trackNumber: 1
            })
        );

        const sourceId = await registerAndScanSource();

        const db = database.getDatabase();

        // Simulate a database error during file association
        db.exec(`
            CREATE TRIGGER reject_recognition
            BEFORE UPDATE OF media_id ON media_files
            WHEN NEW.media_id IS NOT NULL
            BEGIN
                SELECT RAISE(
                    ABORT,
                    'Simulated recognition failure'
                );
            END;
        `);

        const result =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(result.failed).toBe(2);
        expect(result.recognized).toBe(0);
        expect(result.failures).toHaveLength(2);

        const files =
            fileRepository.getMediaFilesBySource(sourceId);

        expect(
            files.every(file => file.mediaId === null)
        ).toBe(true);

        const mediaCount = db.prepare(`
            SELECT COUNT(*) AS count
            FROM media_items
        `).get();

        expect(mediaCount?.count).toBe(0);

        // Remove the simulated database error
        db.exec("DROP TRIGGER reject_recognition");

        const retryResult =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(retryResult.recognized).toBe(2);
        expect(retryResult.failed).toBe(0);

        const retryMediaCount = db.prepare(`
            SELECT COUNT(*) AS count
            FROM media_items
        `).get();

        expect(retryMediaCount?.count).toBe(5);
    });

    it("should prevent concurrent recognitions of the same source", async () => {
        await writeFile(
            join(mediaDirectory, "Test Track.wav"),
            createTaggedWave({
                title: "Test Track",
                artist: "Test Artist",
                album: "Test Album",
                trackNumber: 1
            })
        );

        const sourceId = await registerAndScanSource();

        const firstRecognition =
            recognitionService.recognizeSourceMedia(
                sourceId
            );

        const secondRecognition =
            recognitionService.recognizeSourceMedia(
                sourceId
            );

        await Promise.all([
            expect(firstRecognition).resolves.toMatchObject({
                recognized: 1,
                failed: 0
            }),

            expect(secondRecognition).rejects.toMatchObject({
                code: "RECOGNITION_IN_PROGRESS"
            })
        ]);

        // The source must be available again
        const result =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(result.skipped).toBe(1);
        expect(result.failed).toBe(0);
    });

    it("should retry recognition after an invalid file is corrected", async () => {
        const filePath = join(
            mediaDirectory,
            "Recovered Track.wav"
        );

        await writeFile(
            filePath,
            "Invalid audio content"
        );

        const sourceId = await registerAndScanSource();

        const firstResult =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(firstResult.failed).toBe(1);
        expect(firstResult.recognized).toBe(0);

        // Replace the invalid file with a valid audio file
        await writeFile(
            filePath,
            createTaggedWave({
                title: "Recovered Track",
                artist: "Test Artist",
                album: "Test Album",
                trackNumber: 1
            })
        );

        await scanner.scanSource(sourceId);

        const secondResult =
            await recognitionService.recognizeSourceMedia(
                sourceId
            );

        expect(secondResult.recognized).toBe(1);
        expect(secondResult.failed).toBe(0);
        expect(secondResult.failures).toHaveLength(0);

        const files =
            fileRepository.getMediaFilesBySource(sourceId);

        expect(files).toHaveLength(1);
        expect(files[0]?.mediaId).not.toBeNull();
    });
});