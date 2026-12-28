/**
 * Surveille périodiquement la disponibilité des sources multimédias.
 * Actualise automatiquement leur statut et évite le chevauchement
 * de plusieurs cycles de vérification.
 */

import {
    checkAllSourcesAvailability
} from "./sourceAvailability.js";

export function startSourceAvailabilityMonitor(
    intervalMs = 60_000,
    keyPath?: string
): () => Promise<void> {
    if (
        !Number.isInteger(intervalMs) ||
        intervalMs <= 0 ||
        intervalMs > 2_147_483_647
    ) {
        throw new Error("Invalid source monitoring interval");
    }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let currentCheck: Promise<void>;

    function scheduleNext(): void {
        if (stopped) {
            return;
        }

        timer = setTimeout(() => {
            currentCheck = runCheck();
        }, intervalMs);

        timer.unref();
    }

    async function runCheck(): Promise<void> {
        try {
            await checkAllSourcesAvailability(keyPath);
        } catch {
            console.error("Media source availability check failed");
        } finally {
            scheduleNext();
        }
    }

    currentCheck = runCheck();

    return async () => {
        stopped = true;

        if (timer) {
            clearTimeout(timer);
        }

        await currentCheck;
    };
}