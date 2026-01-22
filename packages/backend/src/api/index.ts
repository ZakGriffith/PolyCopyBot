import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { prettyJSON } from "hono/pretty-json";
import { HTTPException } from "hono/http-exception";

import addressesRoutes from "./routes/addresses.js";
import systemRoutes from "./routes/system.js";
import tradesRoutes from "./routes/trades.js";
import positionsRoutes from "./routes/positions.js";

const app = new Hono();

// Middleware
app.use("*", logger());
app.use("*", prettyJSON());
app.use(
  "*",
  cors({
    // Allow common local dev origins (users often open the UI via 127.0.0.1 instead of localhost)
    origin: [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3001",
    ],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
    credentials: true,
  }),
);

// Health check at root
app.get("/", (c) => {
  return c.json({
    name: "Polymarket Copy Trading Bot API",
    version: "1.0.0",
    status: "running",
    timestamp: new Date().toISOString(),
  });
});

// API Routes
app.route("/api/addresses", addressesRoutes);
app.route("/api/system", systemRoutes);
app.route("/api/trades", tradesRoutes);
app.route("/api/positions", positionsRoutes);

// Error handling
app.onError((err, c) => {
  console.error("API Error:", err);

  if (err instanceof HTTPException) {
    return c.json(
      {
        success: false,
        error: err.message,
      },
      err.status,
    );
  }

  return c.json(
    {
      success: false,
      error: "Internal server error",
    },
    500,
  );
});

// 404 handler
app.notFound((c) => {
  return c.json(
    {
      success: false,
      error: "Not found",
    },
    404,
  );
});

export default app;
