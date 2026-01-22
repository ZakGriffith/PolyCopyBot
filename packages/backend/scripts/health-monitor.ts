/**
 * Health Monitor Script
 *
 * Periodically checks if the backend is running and sends
 * Telegram alerts if it goes down.
 *
 * Usage:
 *   1. Create a Telegram bot via @BotFather and get the token
 *   2. Get your chat ID by messaging @userinfobot
 *   3. Set environment variables:
 *      - TELEGRAM_BOT_TOKEN=your_bot_token
 *      - TELEGRAM_CHAT_ID=your_chat_id
 *   4. Run: npx tsx scripts/health-monitor.ts
 */

const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:3001";
const HEALTH_ENDPOINT = `${BACKEND_URL}/api/system/status`;
const CHECK_INTERVAL_MS = 30 * 1000; // Check every 30 seconds
const ALERT_COOLDOWN_MS = 5 * 60 * 1000; // Don't spam - wait 5 min between alerts

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

interface HealthStatus {
  isUp: boolean;
  lastCheck: Date;
  lastUp: Date | null;
  lastDown: Date | null;
  consecutiveFailures: number;
  lastAlertSent: Date | null;
}

const status: HealthStatus = {
  isUp: true,
  lastCheck: new Date(),
  lastUp: null,
  lastDown: null,
  consecutiveFailures: 0,
  lastAlertSent: null,
};

async function sendTelegramAlert(message: string): Promise<boolean> {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log("[Monitor] Telegram not configured, skipping alert");
    return false;
  }

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
        parse_mode: "HTML",
      }),
    });

    if (!response.ok) {
      console.error(
        "[Monitor] Failed to send Telegram alert:",
        await response.text(),
      );
      return false;
    }

    console.log("[Monitor] Telegram alert sent successfully");
    return true;
  } catch (error) {
    console.error("[Monitor] Error sending Telegram alert:", error);
    return false;
  }
}

async function checkHealth(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000); // 10 second timeout

    const response = await fetch(HEALTH_ENDPOINT, {
      method: "GET",
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      return false;
    }

    const data = await response.json();
    return data.success === true;
  } catch (error) {
    return false;
  }
}

async function runHealthCheck(): Promise<void> {
  const wasUp = status.isUp;
  status.isUp = await checkHealth();
  status.lastCheck = new Date();

  if (status.isUp) {
    status.lastUp = new Date();
    status.consecutiveFailures = 0;

    if (!wasUp) {
      // Just came back up
      console.log(
        `[Monitor] ✅ Backend is BACK UP at ${status.lastUp.toLocaleTimeString()}`,
      );

      const downtime = status.lastDown
        ? Math.round((Date.now() - status.lastDown.getTime()) / 1000)
        : "unknown";

      await sendTelegramAlert(
        `✅ <b>Polybot Backend RECOVERED</b>\n\n` +
          `Service is back online.\n` +
          `Downtime: ${downtime} seconds`,
      );
    } else {
      console.log(
        `[Monitor] ✅ Backend OK - ${new Date().toLocaleTimeString()}`,
      );
    }
  } else {
    status.lastDown = new Date();
    status.consecutiveFailures++;

    console.log(
      `[Monitor] ❌ Backend DOWN - Failures: ${status.consecutiveFailures} - ${new Date().toLocaleTimeString()}`,
    );

    // Send alert if this is a new outage (was up before) or cooldown has passed
    const shouldAlert =
      wasUp || // Just went down
      (status.lastAlertSent &&
        Date.now() - status.lastAlertSent.getTime() > ALERT_COOLDOWN_MS);

    if (shouldAlert && status.consecutiveFailures >= 2) {
      // Wait for 2 consecutive failures to avoid false alarms
      const sent = await sendTelegramAlert(
        `🚨 <b>Polybot Backend DOWN</b>\n\n` +
          `The backend is not responding!\n` +
          `Consecutive failures: ${status.consecutiveFailures}\n` +
          `Last successful: ${status.lastUp?.toLocaleTimeString() || "Never"}\n\n` +
          `Check the server immediately.`,
      );

      if (sent) {
        status.lastAlertSent = new Date();
      }
    }
  }
}

async function main(): Promise<void> {
  console.log("=".repeat(50));
  console.log("Polybot Health Monitor");
  console.log("=".repeat(50));
  console.log(`Backend URL: ${BACKEND_URL}`);
  console.log(`Check interval: ${CHECK_INTERVAL_MS / 1000}s`);
  console.log(`Telegram configured: ${TELEGRAM_BOT_TOKEN ? "Yes" : "No"}`);
  console.log("=".repeat(50));

  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log("\n⚠️  Telegram not configured!");
    console.log("To enable alerts, set these environment variables:");
    console.log("  TELEGRAM_BOT_TOKEN=your_bot_token");
    console.log("  TELEGRAM_CHAT_ID=your_chat_id");
    console.log("\nGet a bot token from @BotFather on Telegram");
    console.log("Get your chat ID from @userinfobot on Telegram\n");
  }

  // Initial check
  await runHealthCheck();

  // Send startup notification
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    await sendTelegramAlert(
      `🟢 <b>Polybot Monitor Started</b>\n\n` +
        `Health monitoring is now active.\n` +
        `Checking every ${CHECK_INTERVAL_MS / 1000} seconds.`,
    );
  }

  // Schedule periodic checks
  setInterval(runHealthCheck, CHECK_INTERVAL_MS);

  console.log("\nMonitor running. Press Ctrl+C to stop.\n");
}

main().catch(console.error);
