/**
 * Point d'entrée du backend.
 * Initialise la base de données et les serveurs HTTP et WebSocket,
 * puis gère leur démarrage, leurs erreurs et leur arrêt propre.
 */

import { config } from "./config.js";
import { createServer } from "node:http";
import app from "./app.js";
import { initializeWebSocketServer } from "./api/ws/wsHub.js";
import { initializeDatabase, closeDatabase } from "./db/database.js";

// Initialize the database
try {
    initializeDatabase();
} catch (error) {
    console.error("Database initialization failed:", error);
    process.exit(1);
}

const server = createServer(app);
const wss = initializeWebSocketServer(server);

// Handle server errors
server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
        console.error(`Port ${config.port} is already in use`);
    } else {
        console.error("Server error:", error);
    }

    closeDatabase();
    process.exit(1);
});

// Start the HTTP server
server.listen(config.port, config.host, () => {
    console.log(`HTTP server running at http://${config.host}:${config.port}`);
    console.log(`WebSocket server running at ws://${config.host}:${config.port}${config.wsPath}`);
});

// Graceful shutdown
let isShuttingDown = false;

function shutdown(): void {
    if (isShuttingDown) {
        return;
    }

    isShuttingDown = true;

    console.log("Shutting down Metflix server...");

    const timeout = setTimeout(() => {
        console.error("Shutdown timeout exceeded");
        process.exit(1);
    }, config.shutdownTimeout);

    wss.close(() => {
        console.log("WebSocket server stopped");

        server.close((error) => {
            clearTimeout(timeout);

            if (error) {
                console.error("Shutdown error:", error);
                process.exit(1);
            }

            console.log("HTTP server stopped");

            try {
                closeDatabase();
                process.exitCode = 0;
            } catch (error) {
                console.error("Database shutdown error:", error);
                process.exitCode = 1;
            }
        });
    });

    for (const client of wss.clients) {
        client.close(1001, "Server shutting down");
    }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);