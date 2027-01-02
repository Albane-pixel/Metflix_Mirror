/**
 * Vérifie les règles de nouvelle tentative
 * des requêtes HTTP vers les fournisseurs externes.
 */

import {
    describe,
    it,
    expect,
    vi
} from "vitest";

import {
    requestWithRetry
} from "../src/library/providers/metadataHttpClient.js";

describe("Metadata HTTP client", () => {
    it("should respect Retry-After before retrying HTTP 503", async () => {
        const request = vi.fn<() => Promise<Response>>();

        const wait = vi.fn<
            (milliseconds: number) => Promise<void>
        >().mockResolvedValue(undefined);

        request.mockResolvedValueOnce(
            new Response(null, {
                status: 503,
                headers: {
                    "Retry-After": "2"
                }
            })
        );

        request.mockResolvedValueOnce(
            new Response(null, {
                status: 200
            })
        );

        const response = await requestWithRetry(
            request,
            wait
        );

        expect(response.status).toBe(200);
        expect(request).toHaveBeenCalledTimes(2);
        expect(wait).toHaveBeenCalledWith(2000);
    });

    it("should stop after three attempts", async () => {
        const request = vi.fn<
            () => Promise<Response>
        >().mockImplementation(async () =>
            new Response(null, {
                status: 429
            })
        );

        const wait = vi.fn<
            (milliseconds: number) => Promise<void>
        >().mockResolvedValue(undefined);

        const response = await requestWithRetry(
            request,
            wait
        );

        expect(response.status).toBe(429);
        expect(request).toHaveBeenCalledTimes(3);
        expect(wait).toHaveBeenCalledTimes(2);
        expect(wait).toHaveBeenNthCalledWith(1, 1000);
        expect(wait).toHaveBeenNthCalledWith(2, 2000);
    });

    it("should not retry authentication or not-found errors", async () => {
        const wait = vi.fn<
            (milliseconds: number) => Promise<void>
        >().mockResolvedValue(undefined);

        for (const status of [401, 403, 404]) {
            const request = vi.fn<
                () => Promise<Response>
            >().mockResolvedValue(
                new Response(null, {
                    status
                })
            );

            const response = await requestWithRetry(
                request,
                wait
            );

            expect(response.status).toBe(status);
            expect(request).toHaveBeenCalledTimes(1);
        }

        expect(wait).not.toHaveBeenCalled();
    });

    it("should defer requests when Retry-After is too long", async () => {
        const request = vi.fn<
            () => Promise<Response>
        >().mockResolvedValue(
            new Response(null, {
                status: 503,
                headers: {
                    "Retry-After": "60"
                }
            })
        );

        const wait = vi.fn<
            (milliseconds: number) => Promise<void>
        >().mockResolvedValue(undefined);

        const response = await requestWithRetry(
            request,
            wait
        );

        expect(response.status).toBe(503);
        expect(request).toHaveBeenCalledTimes(1);
        expect(wait).not.toHaveBeenCalled();
    });

    it("should propagate network errors without retrying", async () => {
        const request = vi.fn<
            () => Promise<Response>
        >().mockRejectedValue(
            new Error("Network unavailable")
        );

        const wait = vi.fn<
            (milliseconds: number) => Promise<void>
        >().mockResolvedValue(undefined);

        await expect(
            requestWithRetry(request, wait)
        ).rejects.toThrow("Network unavailable");

        expect(request).toHaveBeenCalledTimes(1);
        expect(wait).not.toHaveBeenCalled();
    });
});