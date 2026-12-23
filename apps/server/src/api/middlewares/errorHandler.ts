import type { Request, Response, NextFunction } from "express";

// Handle unknown routes (404)
export function notFoundHandler(req: Request, res: Response): void {
    res.status(404).json({
        error: "Not Found",
        message: `Route ${req.method} ${req.path} not found`
    });
}

// Handle HTTP errors
export function errorHandler(
    err: unknown,
    _req: Request,
    res: Response,
    next: NextFunction
): void {
    if (res.headersSent) {
        next(err);
        return;
    }

    // Handle invalid JSON bodies (400)
    if (
        err instanceof SyntaxError &&
        "type" in err &&
        err.type === "entity.parse.failed"
    ) {
        res.status(400).json({
            error: "Bad Request",
            message: "Invalid JSON body"
        });
        return;
    }

    // Handle unexpected server errors (500)
    console.error(err);

    res.status(500).json({
        error: "Internal Server Error",
        message: "An unexpected error occurred"
    });
}