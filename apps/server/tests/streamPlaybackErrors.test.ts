/**
 * Vérifie la résistance du streaming et de la progression de lecture
 * aux erreurs réseau, aux sources indisponibles, aux interruptions
 * et aux échecs de persistance.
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
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { createServer } from "node:http";
import type { Server } from "node:http";

import { Readable } from "node:stream";

type DatabaseModule = typeof import("../src/db/database.js");

const FILE_CONTENT = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const smbConnect = vi.fn();

const smbClose = vi.fn();

const smbStat = vi.fn();

const smbRead = vi.fn();

let directory: string | undefined;
let database: DatabaseModule | undefined;
let server: Server | undefined;

let baseUrl: string;
let localSourceId: number;
let smbSourceId: number;
let sourcePath: string;

function getDatabase() {
    if (!database) {
        throw new Error("Test database is not initialized");
    }

    return database.getDatabase();
}

function createSource(
    type: "local" | "smb",
    location: string,
    status = "available"
): number {
    const result = getDatabase().prepare(`
        INSERT INTO sources (
            name,
            type,
            location,
            status
        )
        VALUES (?, ?, ?, ?)
    `).run(
        `${type} source`,
        type,
        location,
        status
    );

    return Number(result.lastInsertRowid);
}

function createMedia(type = "movie"): number {
    const result = getDatabase().prepare(`
        INSERT INTO media_items (
            type,
            title
        )
        VALUES (?, ?)
    `).run(
        type,
        "Streaming Error Test"
    );

    return Number(result.lastInsertRowid);
}

function registerFile(
    sourceId: number,
    filePath: string,
    mediaId: number | null = null
): number {
    const result = getDatabase().prepare(`
        INSERT INTO media_files (
            source_id,
            media_id,
            relative_path,
            size_bytes,
            modified_at_ms
        )
        VALUES (?, ?, ?, ?, ?)
    `).run(
        sourceId,
        mediaId,
        filePath,
        FILE_CONTENT.length,
        Date.now()
    );

    return Number(result.lastInsertRowid);
}

async function updateProgress(
    fileId: number,
    positionSeconds: number,
    durationSeconds: number,
    completed = false
): Promise<Response> {
    return fetch(
        `${baseUrl}/api/playback/${fileId}/progress`,
        {
            method: "PUT",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                positionSeconds,
                durationSeconds,
                completed
            })
        }
    );
}

describe("Streaming and playback error handling", () => {
    beforeEach(async () => {
        vi.resetModules();

        smbConnect.mockReset();
        smbClose.mockReset();
        smbStat.mockReset();
        smbRead.mockReset();

        smbConnect.mockResolvedValue(undefined);
        smbClose.mockResolvedValue(undefined);

        smbStat.mockResolvedValue({
            size: FILE_CONTENT.length,
            isFile: true,
            isDirectory: false
        });

        smbRead.mockImplementation(() => {
            return Readable.from(
                [Buffer.from(FILE_CONTENT)],
                { objectMode: false }
            );
        });

        // Simulate SMB without requiring a network server
        vi.doMock("smb3-client", async () => {
            const actual =
                await vi.importActual<typeof import("smb3-client")>(
                    "smb3-client"
                );

            return {
                ...actual,

                Client: class {
                    connect = smbConnect;
                    close = smbClose;
                    stat = smbStat;
                    createReadStream = smbRead;
                }
            };
        });

        // Avoid accessing real source credentials during tests
        vi.doMock("../src/library/smbSources.js", async () => {
            const actual = await vi.importActual<
                typeof import("../src/library/smbSources.js")
            >("../src/library/smbSources.js");

            return {
                ...actual,

                getSmbSourceConnectionOptions: () => ({
                    host: "127.0.0.1",
                    port: 1446,
                    mode: "guest"
                })
            };
        });

        directory = mkdtempSync(
            join(tmpdir(), "metflix-stream-errors-")
        );

        sourcePath = join(directory, "media");

        mkdirSync(sourcePath);

        vi.stubEnv(
            "DATABASE_PATH",
            join(directory, "test.sqlite")
        );

        database = await import("../src/db/database.js");

        database.initializeDatabase();

        localSourceId = createSource(
            "local",
            sourcePath
        );

        smbSourceId = createSource(
            "smb",
            "smb://127.0.0.1:1446/Films"
        );

        const { default: app } =
            await import("../src/app.js");

        const httpServer = createServer(app);

        server = httpServer;

        await new Promise<void>((resolve, reject) => {
            httpServer.once("error", reject);

            httpServer.listen(
                0,
                "127.0.0.1",
                resolve
            );
        });

        const address = httpServer.address();

        if (!address || typeof address === "string") {
            throw new Error(
                "Unable to retrieve test server address"
            );
        }

        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
        try {
            const httpServer = server;

            if (httpServer?.listening) {
                await new Promise<void>((resolve, reject) => {
                    httpServer.close(error => {
                        if (error) {
                            reject(error);
                            return;
                        }

                        resolve();
                    });

                    httpServer.closeAllConnections();
                });
            }
        } finally {
            database?.closeDatabase();

            if (directory) {
                rmSync(directory, {
                    recursive: true,
                    force: true
                });
            }

            server = undefined;
            database = undefined;
            directory = undefined;

            vi.doUnmock("smb3-client");

            vi.doUnmock("../src/library/smbSources.js");

            vi.unstubAllEnvs();
        }
    });

    it("should return 503 when a local source disappears", async () => {
        const fileId = registerFile(
            localSourceId,
            "Movie.mp4"
        );

        rmSync(sourcePath, {
            recursive: true,
            force: true
        });

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(503);

        expect(await response.json()).toMatchObject({
            error: "SOURCE_UNAVAILABLE"
        });
    });

    it("should reject invalid ranges and clamp oversized ranges", async () => {
        writeFileSync(
            join(sourcePath, "Movie.mp4"),
            FILE_CONTENT
        );

        const fileId = registerFile(
            localSourceId,
            "Movie.mp4"
        );

        const invalidRanges = [
            "bytes=10-5",
            "bytes=-0",
            "bytes=invalid",
            "bytes=0-1,5-6",
            "bytes=999999999999999999999-"
        ];

        for (const range of invalidRanges) {
            const response = await fetch(
                `${baseUrl}/api/stream/${fileId}`,
                {
                    headers: {
                        Range: range
                    }
                }
            );

            expect(response.status).toBe(416);

            expect(response.headers.get("content-range"))
                .toBe("bytes */36");
        }

        const oversized = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=30-999999999999999999999"
                }
            }
        );

        expect(oversized.status).toBe(206);

        expect(await oversized.text())
            .toBe("UVWXYZ");
    });

    it("should handle empty media files", async () => {
        writeFileSync(
            join(sourcePath, "Empty.mp4"),
            ""
        );

        const fileId = registerFile(
            localSourceId,
            "Empty.mp4"
        );

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(200);

        expect(response.headers.get("content-length"))
            .toBe("0");

        expect(await response.text())
            .toBe("");

        const partial = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=0-"
                }
            }
        );

        expect(partial.status).toBe(416);
    });

    it("should stream only the requested SMB byte range", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Movie.mp4"
        );

        smbRead.mockReturnValueOnce(
            Readable.from(
                [Buffer.from("ABCDEF")],
                { objectMode: false }
            )
        );

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=10-15"
                }
            }
        );

        expect(response.status).toBe(206);

        expect(await response.text())
            .toBe("ABCDEF");

        expect(smbRead).toHaveBeenCalledWith(
            "Films/Movie.mp4",
            expect.objectContaining({
                start: 10n,
                end: 15n
            })
        );

        await vi.waitFor(() => {
            expect(smbClose)
                .toHaveBeenCalledTimes(1);
        });
    });

    it("should close SMB connections when connection fails", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Movie.mp4"
        );

        smbConnect.mockRejectedValueOnce(
            new Error("Private connection error")
        );

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(503);

        expect(smbClose)
            .toHaveBeenCalledTimes(1);

        const body = await response.text();

        expect(body).not.toContain(
            "Private connection error"
        );
    });

    it("should return 404 for missing SMB files", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Missing.mp4"
        );

        smbStat.mockRejectedValueOnce({
            status: 0xC0000034
        });

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(404);

        expect(smbClose)
            .toHaveBeenCalledTimes(1);
    });

    it("should return 503 when streaming fails before sending data", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Movie.mp4"
        );

        const brokenStream = new Readable({
            read() {
                this.destroy(
                    new Error("Simulated SMB read failure")
                );
            }
        });

        smbRead.mockReturnValueOnce(
            brokenStream
        );

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(503);

        expect(await response.json()).toMatchObject({
            error: "SOURCE_UNAVAILABLE"
        });

        expect(brokenStream.destroyed).toBe(true);

        expect(smbClose)
            .toHaveBeenCalledTimes(1);
    });

    it("should interrupt incomplete SMB streams", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Movie.mp4"
        );

        smbRead.mockReturnValueOnce(
            Readable.from(
                [Buffer.from("ABC")],
                { objectMode: false }
            )
        );

        const download = async () => {
            const response = await fetch(
                `${baseUrl}/api/stream/${fileId}`
            );

            await response.arrayBuffer();
        };

        await expect(download()).rejects.toThrow();

        await vi.waitFor(() => {
            expect(smbClose)
                .toHaveBeenCalledTimes(1);
        });
    });

    it("should release SMB resources when the client disconnects", async () => {
        const fileId = registerFile(
            smbSourceId,
            "Movie.mp4"
        );

        const blockedStream = new Readable({
            read() {
                // Simulate a source waiting for network data
            }
        });

        smbRead.mockReturnValueOnce(blockedStream);

        const controller = new AbortController();

        const request = fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                signal: controller.signal
            }
        );

        const rejected = expect(request)
            .rejects.toThrow();

        await vi.waitFor(() => {
            expect(smbRead)
                .toHaveBeenCalledTimes(1);
        }, {
            timeout: 3000
        });

        controller.abort();

        await rejected;

        await vi.waitFor(() => {
            expect(blockedStream.destroyed).toBe(true);

            expect(smbClose)
                .toHaveBeenCalledTimes(1);
        }, {
            timeout: 3000
        });
    });

    it("should roll back incomplete playback progress updates", async () => {
        const mediaId = createMedia();

        const fileId = registerFile(
            localSourceId,
            "Movie.mp4",
            mediaId
        );

        const initial = await updateProgress(
            fileId,
            15,
            100
        );

        expect(initial.status).toBe(200);

        // Simulate a database error while marking the media as watched
        getDatabase().exec(`
            CREATE TRIGGER reject_watched_update

            BEFORE INSERT ON media_state

            WHEN NEW.watched = 1

            BEGIN
                SELECT RAISE(
                    ABORT,
                    'Simulated watched state failure'
                );
            END;
        `);

        const failed = await updateProgress(
            fileId,
            100,
            100,
            true
        );

        expect(failed.status).toBe(500);

        const progressResponse = await fetch(
            `${baseUrl}/api/playback/${fileId}/progress`
        );

        const progress = await progressResponse.json();

        // The previous progress must remain intact
        expect(progress.positionSeconds).toBe(15);
        expect(progress.completed).toBe(false);

        const mediaResponse = await fetch(
            `${baseUrl}/api/media/${mediaId}`
        );

        const media = await mediaResponse.json();

        expect(media.watched).toBe(false);
    });

    it("should preserve playback progress when a source becomes unavailable", async () => {
        const mediaId = createMedia();

        const fileId = registerFile(
            localSourceId,
            "Movie.mp4",
            mediaId
        );

        const saved = await updateProgress(
            fileId,
            30,
            100
        );

        expect(saved.status).toBe(200);

        getDatabase().prepare(`
            UPDATE sources
            SET status = 'unavailable'
            WHERE id = ?
        `).run(localSourceId);

        const progressResponse = await fetch(
            `${baseUrl}/api/playback/${fileId}/progress`
        );

        expect(progressResponse.status).toBe(200);

        const progress = await progressResponse.json();

        expect(progress.positionSeconds).toBe(30);
        expect(progress.resumePositionSeconds).toBe(30);
    });
});