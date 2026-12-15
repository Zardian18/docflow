CREATE TABLE "reminder_dismissals" (
	"employee_id" uuid NOT NULL,
	"interval_id" uuid NOT NULL,
	CONSTRAINT "reminder_dismissals_employee_id_interval_id_pk" PRIMARY KEY("employee_id","interval_id")
);
--> statement-breakpoint
ALTER TABLE "reminder_dismissals" ADD CONSTRAINT "reminder_dismissals_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_dismissals" ADD CONSTRAINT "reminder_dismissals_interval_id_holder_intervals_id_fk" FOREIGN KEY ("interval_id") REFERENCES "public"."holder_intervals"("id") ON DELETE cascade ON UPDATE no action;