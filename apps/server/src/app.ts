/**
 * Configure l'application Express, les middlewares,
 * les routes de l'API REST et la gestion des erreurs HTTP.
 */

import express from "express";

import healthRoutes from "./api/routes/healthRoutes.js";
import sourceRoutes from "./api/routes/sourceRoutes.js";
import scanRoutes from "./api/routes/scanRoutes.js";
import metadataRoutes from "./api/routes/metadataRoutes.js";
import mediaRoutes from "./api/routes/mediaRoutes.js";
import streamRoutes from "./api/routes/streamRoutes.js";
import playbackRoutes from "./api/routes/playbackRoutes.js";

import {
    notFoundHandler,
    errorHandler
} from "./api/middlewares/errorHandler.js";

const app = express();

app.use(express.json());

// Routes
app.use(healthRoutes);
app.use("/api/sources", sourceRoutes);
app.use("/api/sources", scanRoutes);
app.use("/api/media", metadataRoutes);
app.use("/api/media", mediaRoutes);
app.use("/api/stream", streamRoutes);
app.use("/api/playback", playbackRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;