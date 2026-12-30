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

let directory: string;
let mediaPath: string;

let database: typeof import("../src/db/database.js");
let scanner: typeof import("../src/library/scanner.js");
let sources: typeof import("../src/library/sources.js");
let musicRecognizer: typeof import("../src/library/musicRecognizer.js");
let recognitionService: typeof import("../src/library/recognitionService.js");
let mediaRepository: typeof import("../src/db/mediaRepository.js");
let fileRepository: typeof import("../src/db/mediaFileRepository.js");

beforeEach(async () => {
    vi.resetModules();

    directory = await mkdtemp(
        join(tmpdir(), "metflix-music-recognition-")
    );

    mediaPath = join(directory, "media");

    await mkdir(mediaPath);

    vi.stubEnv(
        "DATABASE_PATH",
        join(directory, "metflix.sqlite")
    );

    database = await import("../src/db/database.js");
    scanner = await import("../src/library/scanner.js");
    sources = await import("../src/library/sources.js");

    musicRecognizer = await import(
        "../src/library/musicRecognizer.js"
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

        await rm(directory, {
            recursive: true,
            force: true
        });
    }
});

describe("Music recognition", () => {
    it("should extract metadata from an audio file", async () => {
        await writeFile(
            join(mediaPath, "file.wav"),
            createTaggedWave({
                title: "Test Track",
                artist: "Test Artist",
                album: "Test Album",
                trackNumber: 1,
                year: 2020
            })
        );

        const source = await sources.addLocalSource(
            "Music",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const file = fileRepository
            .getMediaFilesBySource(source.id)[0];

        if (!file) {
            throw new Error("Audio file not found");
        }

        const metadata =
            await musicRecognizer.extractMusicMetadata(file.id);

        expect(metadata).toMatchObject({
            title: "Test Track",
            artist: "Test Artist",
            album: "Test Album",
            albumArtist: "Test Artist",
            trackNumber: 1,
            releaseYear: 2020
        });
    });

    it("should create albums and tracks without duplicates", async () => {
        const firstTrack = createTaggedWave({
            title: "First Track",
            artist: "Test Artist",
            album: "Test Album",
            trackNumber: 1,
            year: 2020
        });

        const secondTrack = createTaggedWave({
            title: "Second Track",
            artist: "Test Artist",
            album: "Test Album",
            trackNumber: 2,
            year: 2020
        });

        await writeFile(join(mediaPath, "track1.wav"), firstTrack);

        await writeFile(
            join(mediaPath, "track1-copy.wav"),
            firstTrack
        );

        await writeFile(join(mediaPath, "track2.wav"), secondTrack);

        const source = await sources.addLocalSource(
            "Music",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const result = await recognitionService.recognizeSourceMedia(
            source.id
        );

        expect(result.recognized).toBe(3);
        expect(result.failed).toBe(0);
        expect(result.mediaIds).toHaveLength(2);

        const files = fileRepository.getMediaFilesBySource(
            source.id
        );

        function getMediaForFile(filename: string) {
            const file = files.find(
                item => item.relativePath === filename
            );

            if (!file || file.mediaId === null) {
                throw new Error("Track not recognized");
            }

            const media = mediaRepository.getMediaById(
                file.mediaId
            );

            if (!media) {
                throw new Error("Track not found");
            }

            return media;
        }

        const first = getMediaForFile("track1.wav");
        const copy = getMediaForFile("track1-copy.wav");
        const second = getMediaForFile("track2.wav");

        expect(first.id).toBe(copy.id);

        expect(first.parentId).toBe(second.parentId);

        expect(first).toMatchObject({
            type: "track",
            title: "First Track",
            artist: "Test Artist",
            sequenceNumber: 1
        });

        expect(second.sequenceNumber).toBe(2);

        if (first.parentId === null) {
            throw new Error("Album not found");
        }

        const album = mediaRepository.getMediaById(
            first.parentId
        );

        expect(album).toMatchObject({
            type: "album",
            title: "Test Album",
            artist: "Test Artist",
            releaseYear: 2020
        });
    });

    it("should handle audio files without metadata", async () => {
        await writeFile(
            join(mediaPath, "Unknown Song.wav"),
            createTaggedWave({})
        );

        const source = await sources.addLocalSource(
            "Music",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const file = fileRepository
            .getMediaFilesBySource(source.id)[0];

        if (!file) {
            throw new Error("Audio file not found");
        }

        const metadata =
            await musicRecognizer.extractMusicMetadata(file.id);

        expect(metadata).toMatchObject({
            title: "Unknown Song",
            artist: "Unknown Artist",
            album: "Unknown Album",
            releaseYear: null,
            trackNumber: null
        });
    });

    it("should continue recognition when an audio file is invalid", async () => {
        await writeFile(
            join(mediaPath, "valid.wav"),
            createTaggedWave({
                title: "Valid Track",
                artist: "Test Artist",
                album: "Test Album"
            })
        );

        await writeFile(
            join(mediaPath, "invalid.mp3"),
            "invalid audio data"
        );

        const source = await sources.addLocalSource(
            "Music",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const result = await recognitionService.recognizeSourceMedia(
            source.id
        );

        expect(result.recognized).toBe(1);
        expect(result.failed).toBe(1);

        const files = fileRepository.getMediaFilesBySource(
            source.id
        );

        expect(
            files.find(file => file.relativePath === "invalid.mp3")
                ?.mediaId
        ).toBeNull();
    });
});