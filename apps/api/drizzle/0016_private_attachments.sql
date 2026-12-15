CREATE TABLE "private_attachments" (
	"audience_id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"file_key" text NOT NULL,
	"file_name" text NOT NULL,
	"file_mime" text NOT NULL,
	"file_size" integer NOT NULL,
	"file_sha256" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "private_attachments" ADD CONSTRAINT "private_attachments_audience_id_audiences_id_fk" FOREIGN KEY ("audience_id") REFERENCES "public"."audiences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_attachments" ADD CONSTRAINT "private_attachments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;