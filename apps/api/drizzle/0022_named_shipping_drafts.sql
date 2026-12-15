ALTER TYPE "public"."doc_kind" ADD VALUE 'SHIPPING_DRAFT';--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "document_name" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "set_number" integer;