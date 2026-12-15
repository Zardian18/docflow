-- Keep the former enum value readable for compatible clients. Change only employee
-- capabilities, not order assignments, gates, pinned templates, votes or history.
INSERT INTO "employee_capabilities" ("employee_id", "capability")
SELECT "employee_id", 'APPROVER' FROM "employee_capabilities" WHERE "capability" = 'HEAD_APPROVER'
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "employee_capabilities" WHERE "capability" = 'HEAD_APPROVER';
