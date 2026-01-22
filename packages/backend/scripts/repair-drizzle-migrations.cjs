// Repairs drift between actual DB schema and Drizzle's migration tracking table.
// This is useful if the DB was reset/restored without the corresponding entries in
// drizzle.__drizzle_migrations.
//
// Usage:
//   node scripts/repair-drizzle-migrations.cjs
//
// NOTE: This script is intentionally conservative: it only inserts missing hashes
// for existing migrations (0001/0002) and prints the resulting migration table.

require("dotenv").config({ path: ".env" });
const postgres = require("postgres");

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const MIGRATIONS = [
  // These hashes are sha256 of the SQL file contents (computed locally).
  {
    file: "0001_military_swordsman.sql",
    hash: "8bdb3ef701eda88dc89c8624755275c8dd79ddd2fc32ee360286030c9d1c0faf",
    createdAt: "1767743039129",
  },
  {
    file: "0002_open_oracle.sql",
    hash: "1516395127e0b8b599c7209dea4fb086c285e6fbf48a0d11f795c44b38f2eb17",
    createdAt: "1767897935048",
  },
];

async function main() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  try {
    for (const m of MIGRATIONS) {
      await sql.unsafe(
        `insert into drizzle.__drizzle_migrations (hash, created_at)
         select '${m.hash}', '${m.createdAt}'
         where not exists (
           select 1 from drizzle.__drizzle_migrations where hash = '${m.hash}'
         )`,
      );
    }

    const rows = await sql.unsafe(
      "select * from drizzle.__drizzle_migrations order by id asc",
    );
    console.log(rows);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
