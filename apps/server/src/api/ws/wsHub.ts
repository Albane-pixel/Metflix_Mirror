/**
 * Initialise le serveur WebSocket et gère les connexions,
 * les échanges de messages, les déconnexions et les erreurs.
 */

import { WebSocketServer } from "ws";
import type { Server } from "node:http";
import { config } from "../../config.js";

export function initializeWebSocketServer(server: Server): WebSocketServer {
    const wss = new WebSocketServer({
        server,
        path: config.wsPath
    });

    wss.on("connection", (socket) => {
        console.log("WebSocket client connected");

        socket.on("message", (data) => {
            const message = data.toString();

            console.log("Message received:", message);

            socket.send(message);
        });

        socket.on("close", () => {
            console.log("WebSocket client disconnected");
        });

        socket.on("error", (error) => {
            console.error("WebSocket client error:", error);
        });
    });

    wss.on("error", (error) => {
        console.error("WebSocket server error:", error);
    });

    return wss;
}