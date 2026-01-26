import "dotenv/config";
import { db } from "../src/db/index.js";
import { systemErrors } from "../src/db/schema.js";
import { desc } from "drizzle-orm";

async function main() {
  console.log("Fetching last 2 system errors...\n");

  const errors = await db
    .select()
    .from(systemErrors)
    .orderBy(desc(systemErrors.createdAt))
    .limit(2);

  if (errors.length === 0) {
    console.log("No system errors found.");
    return;
  }

  for (const error of errors) {
    console.log("=".repeat(80));
    console.log(`ID: ${error.id}`);
    console.log(`Created: ${error.createdAt}`);
    console.log(`Component: ${error.component}`);
    console.log(`Severity: ${error.severity}`);
    console.log(`Resolved: ${error.resolved}`);
    console.log(`\nMessage: ${error.message}`);
    console.log(`\nDetails:`);
    console.log(JSON.stringify(error.details, null, 2));
    console.log("");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
