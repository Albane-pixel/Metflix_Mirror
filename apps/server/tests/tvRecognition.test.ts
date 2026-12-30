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
        join(tmpdir(), "metflix-tv-recognition-")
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

describe("TV series and episode recognition", () => {
    it("should recognize the SxxExx episode format", () => {
        expect(
            recognizer.recognizeTvEpisode(
                "Breaking.Bad.S02E03.mkv"
            )
        ).toEqual({
            seriesTitle: "Breaking Bad",
            releaseYear: null,
            seasonNumber: 2,
            episodeNumber: 3
        });
    });

    it("should recognize the season x episode format", () => {
        expect(
            recognizer.recognizeTvEpisode(
                "The.Office.1x02.mp4"
            )
        ).toEqual({
            seriesTitle: "The Office",
            releaseYear: null,
            seasonNumber: 1,
            episodeNumber: 2
        });
    });

    it("should identify the series release year", () => {
        expect(
            recognizer.recognizeTvEpisode(
                "The.Office.(2005).S01.E02.webm"
            )
        ).toEqual({
            seriesTitle: "The Office",
            releaseYear: 2005,
            seasonNumber: 1,
            episodeNumber: 2
        });
    });

    it("should recognize special episodes", () => {
        expect(
            recognizer.recognizeTvEpisode(
                "Doctor.Who.S00E01.mkv"
            )
        ).toMatchObject({
            seasonNumber: 0,
            episodeNumber: 1
        });
    });

    it("should ignore movies, audio and multi-episode files", () => {
        expect(
            recognizer.recognizeTvEpisode(
                "Interstellar.2014.mkv"
            )
        ).toBeNull();

        expect(
            recognizer.recognizeTvEpisode(
                "Serie.S01E02.mp3"
            )
        ).toBeNull();

        expect(
            recognizer.recognizeTvEpisode(
                "Serie.S01E02E03.mkv"
            )
        ).toBeNull();

        expect(
            recognizer.recognizeMovie(
                "Serie.S01E02E03.mkv"
            )
        ).toBeNull();
    });

    it("should create a series hierarchy without duplicates", async () => {
        await writeFile(
            join(mediaPath, "Dark.S01E01.mkv"),
            "episode 1"
        );

        await writeFile(
            join(mediaPath, "Dark.S01E01.mp4"),
            "second episode file"
        );

        await writeFile(
            join(mediaPath, "Dark.S01E02.mkv"),
            "episode 2"
        );

        await writeFile(
            join(mediaPath, "Dark.S02E01.mkv"),
            "season 2 episode 1"
        );

        await writeFile(
            join(mediaPath, "Inception.2010.mkv"),
            "movie"
        );

        const source = await sources.addLocalSource(
            "Media",
            mediaPath
        );

        await scanner.scanSource(source.id);

        const result = recognizer.recognizeMediaForSource(
            source.id
        );

        expect(result.recognized).toBe(5);
        expect(result.failed).toBe(0);
        expect(result.mediaIds).toHaveLength(4);

        const files = fileRepository.getMediaFilesBySource(
            source.id
        );

        function getMedia(id: number | null | undefined) {
            if (typeof id !== "number") {
                throw new Error("Media ID not found");
            }

            const media = mediaRepository.getMediaById(id);

            if (!media) {
                throw new Error("Media not found");
            }

            return media;
        }

        function getMediaForFile(filename: string) {
            const file = files.find(
                item => item.relativePath === filename
            );

            return getMedia(file?.mediaId);
        }

        const episode1 = getMediaForFile("Dark.S01E01.mkv");
        const episode1Copy = getMediaForFile("Dark.S01E01.mp4");
        const episode2 = getMediaForFile("Dark.S01E02.mkv");
        const episode3 = getMediaForFile("Dark.S02E01.mkv");

        expect(episode1.type).toBe("episode");
        expect(episode1.sequenceNumber).toBe(1);

        expect(episode1Copy.id).toBe(episode1.id);

        expect(episode2.sequenceNumber).toBe(2);

        expect(episode2.parentId).toBe(episode1.parentId);

        expect(episode3.parentId).not.toBe(episode1.parentId);

        const season1 = getMedia(episode1.parentId);
        const season2 = getMedia(episode3.parentId);

        expect(season1.type).toBe("season");
        expect(season1.sequenceNumber).toBe(1);

        expect(season2.type).toBe("season");
        expect(season2.sequenceNumber).toBe(2);

        expect(season1.parentId).toBe(season2.parentId);

        const series = getMedia(season1.parentId);

        expect(series).toMatchObject({
            type: "series",
            title: "Dark"
        });

        const movie = getMediaForFile("Inception.2010.mkv");

        expect(movie).toMatchObject({
            type: "movie",
            title: "Inception",
            releaseYear: 2010
        });

        const secondRecognition =
            recognizer.recognizeMediaForSource(source.id);

        expect(secondRecognition.recognized).toBe(0);
    });
});