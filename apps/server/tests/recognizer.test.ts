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

let directory: string;
let mediaPath: string;

let database: typeof import("../src/db/database.js");
let recognizer: typeof import("../src/library/recognizer.js");
let scanner: typeof import("../src/library/scanner.js");
let sources: typeof import("../src/library/sources.js");
let mediaRepository: typeof import("../src/db/mediaRepository.js");
let fileRepository: typeof import("../src/db/mediaFileRepository.js");

beforeEach(async () => {
    vi.resetModules();

    directory = await mkdtemp(
        join(tmpdir(), "metflix-recognition-")
    );

    mediaPath = join(directory, "media");

    await mkdir(mediaPath);

    vi.stubEnv(
        "DATABASE_PATH",
        join(directory, "metflix.sqlite")
    );

    database = await import("../src/db/database.js");
    recognizer = await import("../src/library/recognizer.js");
    scanner = await import("../src/library/scanner.js");
    sources = await import("../src/library/sources.js");
    mediaRepository = await import("../src/db/mediaRepository.js");
    fileRepository = await import("../src/db/mediaFileRepository.js");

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

describe("Movie recognition", () => {
    it("should identify movie titles and release years", () => {
        expect(
            recognizer.recognizeMovie("Interstellar.2014.mkv")
        ).toEqual({
            title: "Interstellar",
            releaseYear: 2014
        });

        expect(
            recognizer.recognizeMovie(
                "Inception.2010.1080p.BluRay.x264.mkv"
            )
        ).toEqual({
            title: "Inception",
            releaseYear: 2010
        });

        expect(
            recognizer.recognizeMovie(
                "The.Dark.Knight.(2008).mp4"
            )
        ).toEqual({
            title: "The Dark Knight",
            releaseYear: 2008
        });
    });

    it("should preserve numbers in movie titles", () => {
        expect(
            recognizer.recognizeMovie(
                "2001.A.Space.Odyssey.1968.mkv"
            )
        ).toEqual({
            title: "2001 A Space Odyssey",
            releaseYear: 1968
        });

        expect(
            recognizer.recognizeMovie("1917.mkv")
        ).toEqual({
            title: "1917",
            releaseYear: null
        });
    });

    it("should ignore episodes and audio files", () => {
        expect(
            recognizer.recognizeMovie("Serie.S01E02.mkv")
        ).toBeNull();

        expect(
            recognizer.recognizeMovie("Serie.1x02.mp4")
        ).toBeNull();

        expect(
            recognizer.recognizeMovie("Track.mp3")
        ).toBeNull();
    });

    it("should recognize movies and avoid duplicate media items", async () => {
        await writeFile(
            join(mediaPath, "Interstellar.2014.mkv"),
            "movie"
        );

        await writeFile(
            join(mediaPath, "Interstellar (2014).mp4"),
            "second movie file"
        );

        await writeFile(
            join(mediaPath, "Serie.S01E01.mkv"),
            "episode"
        );

        const source = await sources.addLocalSource(
            "Movies",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const result = recognizer.recognizeMoviesForSource(
            source.id
        );

        expect(result.recognized).toBe(2);
        expect(result.skipped).toBe(1);
        expect(result.failed).toBe(0);
        expect(result.mediaIds).toHaveLength(1);

        const files = fileRepository.getMediaFilesBySource(
            source.id
        );

        const movies = files.filter(
            file => file.mediaId !== null
        );

        expect(movies).toHaveLength(2);

        const mediaId = result.mediaIds[0];

        expect(mediaId).toBeDefined();

        if (mediaId === undefined) {
            throw new Error("Movie was not recognized");
        }

        expect(
            mediaRepository.getMediaById(mediaId)
        ).toMatchObject({
            title: "Interstellar",
            type: "movie",
            releaseYear: 2014
        });

        expect(movies.every(
            file => file.mediaId === mediaId
        )).toBe(true);

        const secondRecognition =
            recognizer.recognizeMoviesForSource(source.id);

        expect(secondRecognition.recognized).toBe(0);
    });
});