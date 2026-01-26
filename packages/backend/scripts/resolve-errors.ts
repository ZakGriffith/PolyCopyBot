import "dotenv/config";
import { db } from "../src/db/index.js";
import { systemErrors } from "../src/db/schema.js";
import { eq } from "drizzle-orm";

async function main() {
  const errorIds = [
    "0367e833-4b6a-4c4a-9229-15defa2ecba6",
    "14d8e342-ca83-46cf-8410-53791cb26e07",
  ];

  for (const id of errorIds) {
    await db
      .update(systemErrors)
      .set({
        resolved: true,
        resolvedAt: new Date(),
      })
      .where(eq(systemErrors.id, id));
    console.log(`Resolved error: ${id}`);
  }

  console.log("\nDone!");
  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
