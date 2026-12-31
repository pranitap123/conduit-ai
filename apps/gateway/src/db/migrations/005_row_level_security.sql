-- Tenant isolation enforced by the database as well as by every query. ADR-013.
--
-- Dashboard reads run as this role, inside a transaction that names one org.
-- Whoever runs migrations owns the tables and so is exempt from the policies;
-- the role is what makes them bind, even when that user is a superuser.
--
-- If this database user may not create roles, an administrator can do it first:
--   CREATE ROLE conduit_tenant NOLOGIN; GRANT conduit_tenant TO <this user>;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'conduit_tenant') THEN
    CREATE ROLE conduit_tenant NOLOGIN;
    GRANT conduit_tenant TO CURRENT_USER;
  ELSIF NOT pg_has_role(CURRENT_USER, 'conduit_tenant', 'MEMBER') THEN
    GRANT conduit_tenant TO CURRENT_USER;
  END IF;
END $$;

-- NULL when unset, and nothing equals NULL: forgetting to name an org shows no
-- rows rather than all of them.
CREATE FUNCTION current_org() RETURNS UUID LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

ALTER TABLE organizations    ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects         ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys         ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests         ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_attempts ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant ON organizations TO conduit_tenant USING (id = current_org());
CREATE POLICY tenant ON projects      TO conduit_tenant USING (org_id = current_org());
CREATE POLICY tenant ON requests      TO conduit_tenant USING (org_id = current_org());
-- These subqueries are themselves filtered by the policies above.
CREATE POLICY tenant ON api_keys      TO conduit_tenant
  USING (project_id IN (SELECT id FROM projects));
CREATE POLICY tenant ON request_attempts TO conduit_tenant
  USING (EXISTS (SELECT 1 FROM requests r WHERE r.id = request_id));

-- Only what the dashboard does. No access to users at all, and none to key_hash.
GRANT SELECT ON organizations, projects, requests, request_attempts TO conduit_tenant;
GRANT SELECT (id, project_id, name, prefix, last4, created_at, expires_at, revoked_at, last_used_at)
  ON api_keys TO conduit_tenant;
GRANT INSERT ON api_keys TO conduit_tenant;
GRANT UPDATE (revoked_at) ON api_keys TO conduit_tenant;
