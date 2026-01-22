import { db } from "../src/db/index.js";
import {
  observedTrades,
  executedTrades,
  skippedTrades,
  tradeArchive,
} from "../src/db/schema.js";
import { count, min, max } from "drizzle-orm";

async function check() {
  console.log("=== Current Database Status ===\n");

  // Observed trades
  const obsStats = await db
    .select({
      count: count(),
      minDate: min(observedTrades.createdAt),
      maxDate: max(observedTrades.createdAt),
    })
    .from(observedTrades);
  console.log(
    "Observed trades:",
    obsStats[0].count,
    "| Range:",
    obsStats[0].minDate?.toISOString() ?? "N/A",
    "to",
    obsStats[0].maxDate?.toISOString() ?? "N/A",
  );

  // Executed trades
  const execStats = await db
    .select({
      count: count(),
      minDate: min(executedTrades.createdAt),
      maxDate: max(executedTrades.createdAt),
    })
    .from(executedTrades);
  console.log(
    "Executed trades:",
    execStats[0].count,
    "| Range:",
    execStats[0].minDate?.toISOString() ?? "N/A",
    "to",
    execStats[0].maxDate?.toISOString() ?? "N/A",
  );

  // Skipped trades
  const skipStats = await db
    .select({
      count: count(),
      minDate: min(skippedTrades.createdAt),
      maxDate: max(skippedTrades.createdAt),
    })
    .from(skippedTrades);
  console.log(
    "Skipped trades:",
    skipStats[0].count,
    "| Range:",
    skipStats[0].minDate?.toISOString() ?? "N/A",
    "to",
    skipStats[0].maxDate?.toISOString() ?? "N/A",
  );

  // Archive trades
  const archiveStats = await db
    .select({
      count: count(),
      minDate: min(tradeArchive.archivedAt),
      maxDate: max(tradeArchive.archivedAt),
    })
    .from(tradeArchive);
  console.log(
    "Archived trades:",
    archiveStats[0].count,
    "| Range:",
    archiveStats[0].minDate?.toISOString() ?? "N/A",
    "to",
    archiveStats[0].maxDate?.toISOString() ?? "N/A",
  );

  process.exit(0);
}

check();
