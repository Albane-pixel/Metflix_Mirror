/**
 * Point d'entrée du backend.
 * Initialise la base de données, les serveurs HTTP et WebSocket
 * ainsi que la surveillance automatique des sources multimédias.
 * Gère leur démarrage, leurs erreurs et leur arrêt propre.
 */

import { config } from "./config.js";
import { createServer } from "node:http";
import app from "./app.js";

import {
    initializeWebSocketServer
} from "./api/ws/wsHub.js";

import {
    initializeDatabase,
    closeDatabase
} from "./db/database.js";

import {
    startSourceAvailabilityMonitor
} from "./library/sourceAvailabilityMonitor.js";

// Initialize the database
try {
    initializeDatabase();
} catch (error) {
    console.error("Database initialization failed:", error);
    process.exit(1);
}

const server = createServer(app);
const wss = initializeWebSocketServer(server);

let isShuttingDown = false;
let stopSourceMonitor: (() => Promise<void>) | undefined;

// Stop the source availability monitor
async function stopMonitoring(): Promise<void> {
    if (stopSourceMonitor) {
        await stopSourceMonitor();
        stopSourceMonitor = undefined;

        console.log("Source availability monitor stopped");
    }
}

// Handle server errors
server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
        console.error(`Port ${config.port} is already in use`);
    } else {
        console.error("Server error:", error);
    }

    if (isShuttingDown) {
        process.exitCode = 1;
        return;
    }

    isShuttingDown = true;

    const timeout = setTimeout(() => {
        process.exit(1);
    }, config.shutdownTimeout);

    void (async () => {
        try {
            await stopMonitoring();
            closeDatabase();
        } catch (shutdownError) {
            console.error("Shutdown error:", shutdownError);
        } finally {
            clearTimeout(timeout);
            process.exit(1);
        }
    })();
});

// Start the HTTP server and source monitor
server.listen(config.port, config.host, () => {
    if (isShuttingDown) {
        return;
    }

    console.log(`HTTP server running at http://${config.host}:${config.port}`);
    console.log(`WebSocket server running at ws://${config.host}:${config.port}${config.wsPath}`);

    stopSourceMonitor = startSourceAvailabilityMonitor();

    console.log("Source availability monitor started");
});

// Close WebSocket and HTTP servers
function closeServers(): Promise<void> {
    return new Promise((resolve, reject) => {
        wss.close((wsError) => {
            if (!wsError) {
                console.log("WebSocket server stopped");
            }

            server.close((httpError) => {
                if (!httpError) {
                    console.log("HTTP server stopped");
                }

                const error = wsError ?? httpError;

                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            });
        });

        for (const client of wss.clients) {
            client.close(1001, "Server shutting down");
        }
    });
}

// Graceful shutdown
async function shutdown(): Promise<void> {
    if (isShuttingDown) {
        return;
    }

    isShuttingDown = true;

    console.log("Shutting down Metflix server...");

    const timeout = setTimeout(() => {
        console.error("Shutdown timeout exceeded");
        process.exit(1);
    }, config.shutdownTimeout);

    try {
        const results = await Promise.allSettled([
            stopMonitoring(),
            closeServers()
        ]);

        let hasError = false;

        for (const result of results) {
            if (result.status === "rejected") {
                console.error("Shutdown error:", result.reason);
                hasError = true;
            }
        }

        closeDatabase();

        process.exitCode =
            hasError || process.exitCode === 1 ? 1 : 0;
    } catch (error) {
        console.error("Shutdown error:", error);
        process.exitCode = 1;
    } finally {
        clearTimeout(timeout);
    }
}

process.once("SIGINT", () => {
    void shutdown();
});

process.once("SIGTERM", () => {
    void shutdown();
});