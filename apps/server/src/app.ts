import express from "express";
import healthRoutes from "./api/routes/healthRoutes.js";
import {
    notFoundHandler,
    errorHandler
} from "./api/middlewares/errorHandler.js";

const app = express();

app.use(express.json());

// Routes
app.use(healthRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;