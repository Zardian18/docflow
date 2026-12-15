ALTER TYPE "public"."doc_kind" ADD VALUE 'COA' BEFORE 'INVOICE';--> statement-breakpoint
CREATE TABLE "production_batches" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"product_id" uuid NOT NULL,
	"batch_no" text NOT NULL,
	"manufacturer" text NOT NULL,
	"expiry" date NOT NULL,
	"packed_kg" numeric NOT NULL,
	"quantity" numeric NOT NULL,
	"unit" text NOT NULL,
	"coa_text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_product_id_order_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."order_products"("id") ON DELETE cascade ON UPDATE no action;