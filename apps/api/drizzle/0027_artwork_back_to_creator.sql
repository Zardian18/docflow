-- D53: Regulation has no part in Phase 1 artwork; anything waiting for them goes to the Creator
UPDATE "artwork_requests" SET "state" = 'CREATOR' WHERE "state" = 'REGULATION';
