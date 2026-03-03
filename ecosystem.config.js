module.exports = {
  apps: [
    {
      name: "polybot-backend",
      cwd: "./packages/backend",
      script: "dist/index.js",
      interpreter: "node",
      env: {
        NODE_ENV: "production",
      },
      // Restart on crash
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      // Logging
      error_file: "./logs/backend-error.log",
      out_file: "./logs/backend-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      // Give the WebSocket provider time to close on shutdown
      kill_timeout: 10000,
      // Memory management
      max_memory_restart: "500M",
    },
    {
      name: "polybot-frontend",
      cwd: "./packages/nextjs",
      script: "./node_modules/next/dist/bin/next",
      args: "start -p 3000",
      env: {
        NODE_ENV: "production",
      },
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      error_file: "./logs/frontend-error.log",
      out_file: "./logs/frontend-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      max_memory_restart: "500M",
    },
  ],
};