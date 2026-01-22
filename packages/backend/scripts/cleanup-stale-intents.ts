import { db } from "../src/db/index.js";
import { executionIntents } from "../src/db/schema.js";
import { eq, and, lt } from "drizzle-orm";

async function cleanup() {
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

  // Count stale pending intents
  const staleIntents = await db
    .select({ id: executionIntents.id })
    .from(executionIntents)
    .where(
      and(
        eq(executionIntents.status, "pending"),
        lt(executionIntents.createdAt, oneHourAgo),
      ),
    );

  console.log(
    `Found ${staleIntents.length} stale pending intents older than 1 hour`,
  );

  // Mark them as skipped
  if (staleIntents.length > 0) {
    await db
      .update(executionIntents)
      .set({
        status: "skipped",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(executionIntents.status, "pending"),
          lt(executionIntents.createdAt, oneHourAgo),
        ),
      );
    console.log("Marked stale intents as skipped");
  }

  process.exit(0);
}

cleanup().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
