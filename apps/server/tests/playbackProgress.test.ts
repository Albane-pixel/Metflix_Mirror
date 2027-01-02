/**
 * Vérifie la sauvegarde, la récupération et la réinitialisation
 * de la progression de lecture, ainsi que sa persistance
 * et la mise à jour automatique du statut de visionnage.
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
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { Server } from "node:http";

type DatabaseModule = typeof import("../src/db/database.js");

interface ProgressResponse {
    fileId: number;
    mediaId: number | null;
    positionSeconds: number;
    durationSeconds: number | null;
    resumePositionSeconds: number;
    completed: boolean;
    updatedAtMs: number | null;
}

let directory: string | undefined;
let database: DatabaseModule | undefined;
let server: Server | undefined;

let baseUrl: string;
let sourceId: number;

function getDatabase() {
    if (!database) {
        throw new Error("Test database is not initialized");
    }

    return database.getDatabase();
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
        "Playback Test"
    );

    return Number(result.lastInsertRowid);
}

function createFile(
    mediaId: number,
    path = "Example.mp4"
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
        path,
        1024,
        Date.now()
    );

    return Number(result.lastInsertRowid);
}

async function getProgress(
    fileId: number
): Promise<ProgressResponse> {
    const response = await fetch(
        `${baseUrl}/api/playback/${fileId}/progress`
    );

    expect(response.status).toBe(200);

    return await response.json() as ProgressResponse;
}

async function updateProgress(
    fileId: number,
    progress: unknown
): Promise<Response> {
    return fetch(
        `${baseUrl}/api/playback/${fileId}/progress`,
        {
            method: "PUT",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(progress)
        }
    );
}

describe("Playback progress", () => {
    beforeEach(async () => {
        vi.resetModules();

        directory = mkdtempSync(
            join(tmpdir(), "metflix-playback-progress-")
        );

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
            "Playback Test",
            "/test/playback"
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

    it("should return default progress for an unplayed file", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        const progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(0);
        expect(progress.resumePositionSeconds).toBe(0);
        expect(progress.durationSeconds).toBeNull();
        expect(progress.completed).toBe(false);
        expect(progress.updatedAtMs).toBeNull();
    });

    it("should save and update playback progress", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        const saved = await updateProgress(fileId, {
            positionSeconds: 120.5,
            durationSeconds: 7200
        });

        expect(saved.status).toBe(200);

        let progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(120.5);
        expect(progress.resumePositionSeconds).toBe(120.5);
        expect(progress.durationSeconds).toBe(7200);

        const updated = await updateProgress(fileId, {
            positionSeconds: 1800,
            durationSeconds: 7200
        });

        expect(updated.status).toBe(200);

        progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(1800);
        expect(progress.resumePositionSeconds).toBe(1800);
        expect(progress.completed).toBe(false);

        const count = getDatabase().prepare(`
            SELECT COUNT(*) AS count
            FROM playback_progress
            WHERE file_id = ?
        `).get(fileId);

        expect(count?.count).toBe(1);
    });

    it("should keep separate progress for different file versions", async () => {
        const mediaId = createMedia();

        const firstFileId = createFile(
            mediaId,
            "Standard.mp4"
        );

        const secondFileId = createFile(
            mediaId,
            "Extended.mp4"
        );

        expect(
            (await updateProgress(firstFileId, {
                positionSeconds: 150,
                durationSeconds: 7200
            })).status
        ).toBe(200);

        expect(
            (await updateProgress(secondFileId, {
                positionSeconds: 900,
                durationSeconds: 9000
            })).status
        ).toBe(200);

        expect(
            (await getProgress(firstFileId)).positionSeconds
        ).toBe(150);

        expect(
            (await getProgress(secondFileId)).positionSeconds
        ).toBe(900);
    });

    it("should preserve progress after reopening the database", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 1800,
                durationSeconds: 7200
            })).status
        ).toBe(200);

        if (!database) {
            throw new Error("Database is not initialized");
        }

        database.closeDatabase();
        database.initializeDatabase();

        const progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(1800);
        expect(progress.resumePositionSeconds).toBe(1800);
    });

    it("should mark completed movies as watched", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        const response = await updateProgress(fileId, {
            positionSeconds: 7200,
            durationSeconds: 7200,
            completed: true
        });

        expect(response.status).toBe(200);

        const progress = await getProgress(fileId);

        expect(progress.completed).toBe(true);
        expect(progress.resumePositionSeconds).toBe(0);

        const mediaResponse = await fetch(
            `${baseUrl}/api/media/${mediaId}`
        );

        expect(mediaResponse.status).toBe(200);

        const media = await mediaResponse.json();

        expect(media.watched).toBe(true);

        // Resetting progress must not remove watched status
        const reset = await fetch(
            `${baseUrl}/api/playback/${fileId}/progress`,
            { method: "DELETE" }
        );

        expect(reset.status).toBe(204);

        const updatedMediaResponse = await fetch(
            `${baseUrl}/api/media/${mediaId}`
        );

        const updatedMedia = await updatedMediaResponse.json();

        expect(updatedMedia.watched).toBe(true);
    });

    it("should support music without setting watched status", async () => {
        const mediaId = createMedia("track");

        const fileId = createFile(
            mediaId,
            "Track.mp3"
        );

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 240,
                durationSeconds: 240
            })).status
        ).toBe(200);

        const progress = await getProgress(fileId);

        expect(progress.completed).toBe(true);

        const mediaResponse = await fetch(
            `${baseUrl}/api/media/${mediaId}`
        );

        const media = await mediaResponse.json();

        expect(media.watched).toBeNull();
    });

    it("should support files with an unknown duration", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 120,
                durationSeconds: null
            })).status
        ).toBe(200);

        const progress = await getProgress(fileId);

        expect(progress.durationSeconds).toBeNull();
        expect(progress.resumePositionSeconds).toBe(120);
        expect(progress.completed).toBe(false);
    });

    it("should ignore outdated progress when a file changes", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 1200,
                durationSeconds: 7200
            })).status
        ).toBe(200);

        getDatabase().prepare(`
            UPDATE media_files
            SET size_bytes = size_bytes + 1
            WHERE id = ?
        `).run(fileId);

        const progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(0);
        expect(progress.resumePositionSeconds).toBe(0);
        expect(progress.completed).toBe(false);
    });

    it("should reset playback progress", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 900,
                durationSeconds: 7200
            })).status
        ).toBe(200);

        const response = await fetch(
            `${baseUrl}/api/playback/${fileId}/progress`,
            {
                method: "DELETE"
            }
        );

        expect(response.status).toBe(204);

        const progress = await getProgress(fileId);

        expect(progress.positionSeconds).toBe(0);
        expect(progress.resumePositionSeconds).toBe(0);
        expect(progress.updatedAtMs).toBeNull();
    });

    it("should reject invalid playback information", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        const invalidInputs = [
            {
                positionSeconds: -10,
                durationSeconds: 7200
            },
            {
                positionSeconds: 8000,
                durationSeconds: 7200
            },
            {
                positionSeconds: 100,
                durationSeconds: 0
            },
            {
                positionSeconds: "100",
                durationSeconds: 7200
            },
            {
                positionSeconds: 100,
                durationSeconds: 7200,
                completed: "true"
            },
            {}
        ];

        for (const input of invalidInputs) {
            const response = await updateProgress(
                fileId,
                input
            );

            expect(response.status).toBe(400);
        }

        const missing = await fetch(
            `${baseUrl}/api/playback/999999/progress`
        );

        expect(missing.status).toBe(404);

        const invalidId = await fetch(
            `${baseUrl}/api/playback/invalid/progress`
        );

        expect(invalidId.status).toBe(400);
    });

    it("should delete progress when the media file is deleted", async () => {
        const mediaId = createMedia();

        const fileId = createFile(mediaId);

        expect(
            (await updateProgress(fileId, {
                positionSeconds: 120,
                durationSeconds: 7200
            })).status
        ).toBe(200);

        getDatabase().prepare(`
            DELETE FROM media_files
            WHERE id = ?
        `).run(fileId);

        const progress = getDatabase().prepare(`
            SELECT *
            FROM playback_progress
            WHERE file_id = ?
        `).get(fileId);

        expect(progress).toBeUndefined();
    });
});