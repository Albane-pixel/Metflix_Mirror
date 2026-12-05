import { createServer } from "node:http";
import app from "./app.js";

const PORT = 8080;
const HOST = "127.0.0.1";

const server = createServer(app);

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
    console.log(`Metflix server running at http://${HOST}:${PORT}`);
});

// Graceful shutdown
function shutdown(): void {
    console.log("Shutting down Metflix server...");

    server.close(() => {
        console.log("Server stopped");
        process.exit(0);
    });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);