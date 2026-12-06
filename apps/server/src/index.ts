import { createServer } from "node:http";
import app from "./app.js";
import { initializeWebSocketServer } from "./api/ws/wsHub.js";

const PORT = 8080;
const HOST = "127.0.0.1";

const server = createServer(app);
const wss = initializeWebSocketServer(server);

// Handle server errors
server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
        console.error(`Port ${PORT} is already in use`);
    } else {
        console.error("Server error:", error);
    }

    process.exit(1);
});

// Start the HTTP server
server.listen(PORT, HOST, () => {
    console.log(`HTTP server running at http://${HOST}:${PORT}`);
    console.log(`WebSocket server running at ws://${HOST}:${PORT}/ws`);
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
    }, 5000);

    wss.close(() => {
        console.log("WebSocket server stopped");

        server.close((error) => {
            clearTimeout(timeout);

            if (error) {
                console.error("Shutdown error:", error);
                process.exit(1);
            }

            console.log("HTTP server stopped");
            process.exitCode = 0;
        });
    });

    for (const client of wss.clients) {
        client.close(1001, "Server shutting down");
    }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);