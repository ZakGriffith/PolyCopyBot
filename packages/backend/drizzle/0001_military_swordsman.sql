ALTER TABLE "executed_trades" ADD COLUMN "realized_pnl" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "watched_addresses" ADD COLUMN "proxy_wallet" varchar(66);