-- The public demo account. Everyone signed in to it can look and nobody can
-- change anything, whatever their role: see requireSession(). ADR-015.
ALTER TABLE organizations ADD COLUMN is_demo BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX organizations_one_demo_idx ON organizations (is_demo) WHERE is_demo;
