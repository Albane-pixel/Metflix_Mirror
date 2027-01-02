/**
 * Gère les nouvelles tentatives des requêtes HTTP
 * vers les fournisseurs de métadonnées.
 * Respecte Retry-After et limite les tentatives
 * en cas d'indisponibilité temporaire.
 */

import { setTimeout as delay } from "node:timers/promises";

const RETRYABLE_STATUS = new Set([
    429,
    502,
    503,
    504
]);

const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 5000;

type WaitFunction = (milliseconds: number) => Promise<void>;

function getRetryAfterMs(
    response: Response
): number | null {
    const value = response.headers.get("retry-after");

    if (!value) {
        return null;
    }

    if (/^\d+$/.test(value.trim())) {
        return Number(value) * 1000;
    }

    const date = Date.parse(value);

    if (Number.isNaN(date)) {
        return null;
    }

    return Math.max(0, date - Date.now());
}

export async function requestWithRetry(
    request: () => Promise<Response>,
    wait: WaitFunction = delay
): Promise<Response> {
    for (
        let attempt = 1;
        attempt <= MAX_ATTEMPTS;
        attempt++
    ) {
        const response = await request();

        if (
            !RETRYABLE_STATUS.has(response.status) ||
            attempt === MAX_ATTEMPTS
        ) {
            return response;
        }

        const retryAfter = getRetryAfterMs(response);

        const waitingTime = Math.max(
            1000 * 2 ** (attempt - 1),
            retryAfter ?? 0
        );

        // Do not retry earlier than the provider allows
        if (waitingTime > MAX_WAIT_MS) {
            return response;
        }

        await response.body?.cancel()
            .catch(() => undefined);

        await wait(waitingTime);
    }

    throw new Error("Metadata request failed");
}