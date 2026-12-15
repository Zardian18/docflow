CREATE TABLE "artwork_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"document_name" text NOT NULL,
	"file_key" text NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"file_size" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artwork_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"brief" text NOT NULL,
	"state" text DEFAULT 'DESIGN' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artwork_files" ADD CONSTRAINT "artwork_files_request_id_artwork_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."artwork_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_requests" ADD CONSTRAINT "artwork_requests_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "artwork_files_request_idx" ON "artwork_files" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "artwork_order_idx" ON "artwork_requests" USING btree ("order_id");