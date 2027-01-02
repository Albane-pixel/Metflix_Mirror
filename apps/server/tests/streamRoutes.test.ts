/**
 * Vérifie le streaming HTTP des fichiers multimédias locaux,
 * la lecture partielle, les requêtes HEAD et la sécurité
 * des chemins d'accès aux fichiers.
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
    symlinkSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { Server } from "node:http";

type DatabaseModule = typeof import("../src/db/database.js");

const FILE_CONTENT = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

let directory: string | undefined;
let sourcePath: string;
let sourceId: number;

let database: DatabaseModule | undefined;
let server: Server | undefined;

let baseUrl: string;

function getDatabase() {
    if (!database) {
        throw new Error("Test database is not initialized");
    }

    return database.getDatabase();
}

function registerFile(filePath: string): number {
    const result = getDatabase().prepare(`
        INSERT INTO media_files (
            source_id,
            relative_path,
            size_bytes,
            modified_at_ms
        )
        VALUES (?, ?, ?, ?)
    `).run(
        sourceId,
        filePath,
        FILE_CONTENT.length,
        Date.now()
    );

    return Number(result.lastInsertRowid);
}

function createFile(): number {
    writeFileSync(
        join(sourcePath, "Example.mp4"),
        FILE_CONTENT
    );

    return registerFile("Example.mp4");
}

describe("Media streaming", () => {
    beforeEach(async () => {
        vi.resetModules();

        directory = mkdtempSync(
            join(tmpdir(), "metflix-streaming-")
        );

        sourcePath = join(directory, "media");

        mkdirSync(sourcePath);

        vi.stubEnv(
            "DATABASE_PATH",
            join(directory, "test.sqlite")
        );

        database = await import("../src/db/database.js");

        database.initializeDatabase();

        const source = getDatabase().prepare(`
            INSERT INTO sources (
                name,
                type,
                location,
                status
            )
            VALUES (?, 'local', ?, 'available')
        `).run(
            "Streaming Test",
            sourcePath
        );

        sourceId = Number(source.lastInsertRowid);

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

            vi.unstubAllEnvs();
        }
    });

    it("should stream an entire local media file", async () => {
        const fileId = createFile();

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(response.status).toBe(200);

        expect(response.headers.get("content-type"))
            .toBe("video/mp4");

        expect(response.headers.get("content-length"))
            .toBe(String(FILE_CONTENT.length));

        expect(response.headers.get("accept-ranges"))
            .toBe("bytes");

        expect(await response.text())
            .toBe(FILE_CONTENT);
    });

    it("should stream a requested byte range", async () => {
        const fileId = createFile();

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=10-15"
                }
            }
        );

        expect(response.status).toBe(206);

        expect(response.headers.get("content-range"))
            .toBe("bytes 10-15/36");

        expect(response.headers.get("content-length"))
            .toBe("6");

        expect(await response.text())
            .toBe("ABCDEF");
    });

    it("should support open-ended and suffix ranges", async () => {
        const fileId = createFile();

        const openEnded = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=30-"
                }
            }
        );

        expect(openEnded.status).toBe(206);

        expect(await openEnded.text())
            .toBe("UVWXYZ");

        const suffix = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=-4"
                }
            }
        );

        expect(suffix.status).toBe(206);

        expect(await suffix.text())
            .toBe("WXYZ");
    });

    it("should reject unsatisfiable byte ranges", async () => {
        const fileId = createFile();

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                headers: {
                    Range: "bytes=100-200"
                }
            }
        );

        expect(response.status).toBe(416);

        expect(response.headers.get("content-range"))
            .toBe("bytes */36");
    });

    it("should return headers without content for HEAD requests", async () => {
        const fileId = createFile();

        const response = await fetch(
            `${baseUrl}/api/stream/${fileId}`,
            {
                method: "HEAD"
            }
        );

        expect(response.status).toBe(200);

        expect(response.headers.get("content-length"))
            .toBe("36");

        expect(response.headers.get("accept-ranges"))
            .toBe("bytes");

        expect(await response.text())
            .toBe("");
    });

    it("should reject nonexistent and missing files", async () => {
        const nonexistent = await fetch(
            `${baseUrl}/api/stream/99999`
        );

        expect(nonexistent.status).toBe(404);

        const fileId = registerFile("Missing.mp4");

        const missing = await fetch(
            `${baseUrl}/api/stream/${fileId}`
        );

        expect(missing.status).toBe(404);
    });

    it("should prevent access outside the local source", async () => {
        if (!directory) {
            throw new Error("Test directory is not initialized");
        }

        const outsidePath = join(
            directory,
            "Private.mp4"
        );

        writeFileSync(
            outsidePath,
            "private content"
        );

        const traversalId = registerFile("../Private.mp4");

        const traversal = await fetch(
            `${baseUrl}/api/stream/${traversalId}`
        );

        expect(traversal.status).toBe(403);

        symlinkSync(
            outsidePath,
            join(sourcePath, "Link.mp4")
        );

        const linkId = registerFile("Link.mp4");

        const symlink = await fetch(
            `${baseUrl}/api/stream/${linkId}`
        );

        expect(symlink.status).toBe(403);
    });
});