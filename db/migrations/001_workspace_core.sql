BEGIN;

CREATE SCHEMA nexus;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN
    CREATE ROLE nexus_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

ALTER ROLE nexus_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
REVOKE ALL ON SCHEMA nexus FROM PUBLIC;
GRANT USAGE ON SCHEMA nexus TO nexus_app;

CREATE TABLE nexus.users (
  id uuid PRIMARY KEY,
  username text NOT NULL CHECK (
    char_length(username) BETWEEN 3 AND 32
    AND username ~ '^[A-Za-z0-9._-]+$'
  ),
  username_normalized text NOT NULL UNIQUE CHECK (username_normalized = lower(username)),
  password_hash text NOT NULL CHECK (password_hash ~ '^[a-f0-9]{128}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE nexus.workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  owner_id uuid NOT NULL REFERENCES nexus.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE nexus.workspace_memberships (
  workspace_id uuid NOT NULL REFERENCES nexus.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES nexus.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended')),
  invited_by uuid REFERENCES nexus.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz,
  PRIMARY KEY (workspace_id, user_id)
);

ALTER TABLE nexus.workspaces
  ADD CONSTRAINT workspace_owner_must_be_member
  FOREIGN KEY (id, owner_id)
  REFERENCES nexus.workspace_memberships(workspace_id, user_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX workspace_single_active_owner
  ON nexus.workspace_memberships(workspace_id)
  WHERE role = 'owner' AND status = 'active';

CREATE TABLE nexus.projects (
  workspace_id uuid NOT NULL REFERENCES nexus.workspaces(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by)
    REFERENCES nexus.workspace_memberships(workspace_id, user_id) ON DELETE RESTRICT
);

CREATE TABLE nexus.tasks (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  created_by uuid NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 10000),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'in_progress', 'completed')),
  brief jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(brief) = 'object'),
  plan jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(plan) = 'array'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES nexus.projects(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, created_by)
    REFERENCES nexus.workspace_memberships(workspace_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX tasks_workspace_status_updated
  ON nexus.tasks(workspace_id, status, updated_at DESC);
CREATE INDEX tasks_workspace_project
  ON nexus.tasks(workspace_id, project_id);

CREATE TABLE nexus.task_brief_versions (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  task_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  goal text NOT NULL CHECK (char_length(btrim(goal)) BETWEEN 3 AND 180),
  context text NOT NULL DEFAULT '' CHECK (char_length(context) <= 5000),
  constraints_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(constraints_json) = 'array'),
  acceptance_criteria jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(acceptance_criteria) = 'array'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, task_id, version),
  FOREIGN KEY (workspace_id, task_id)
    REFERENCES nexus.tasks(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, created_by)
    REFERENCES nexus.workspace_memberships(workspace_id, user_id) ON DELETE RESTRICT
);

CREATE TABLE nexus.workspace_events (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  actor_id uuid NOT NULL,
  task_id uuid,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z][a-z0-9_.-]{1,63}$'),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, actor_id)
    REFERENCES nexus.workspace_memberships(workspace_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, task_id)
    REFERENCES nexus.tasks(workspace_id, id) ON DELETE RESTRICT
);

CREATE INDEX workspace_events_recent
  ON nexus.workspace_events(workspace_id, created_at DESC);

CREATE TABLE nexus.security_audit_events (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z][a-z0-9_.-]{1,95}$'),
  decision text NOT NULL CHECK (decision IN ('allowed', 'denied', 'rate_limited')),
  tool_category text CHECK (
    tool_category IS NULL OR tool_category IN (
      'shell', 'filesystem_read', 'filesystem_write', 'network',
      'browser', 'messaging', 'calendar', 'payments', 'unknown'
    )
  ),
  target_type text,
  target_id uuid,
  previous_hash char(64) NOT NULL CHECK (previous_hash ~ '^[a-f0-9]{64}$'),
  record_hash char(64) NOT NULL CHECK (record_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, actor_id)
    REFERENCES nexus.workspace_memberships(workspace_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX security_audit_events_recent
  ON nexus.security_audit_events(workspace_id, created_at DESC);

CREATE FUNCTION nexus.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(current_setting('nexus.user_id', true), '')::uuid
$$;

CREATE FUNCTION nexus.current_workspace_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(current_setting('nexus.workspace_id', true), '')::uuid
$$;

CREATE FUNCTION nexus.current_user_role(target_workspace_id uuid)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT membership.role
  FROM nexus.workspace_memberships AS membership
  WHERE membership.workspace_id = target_workspace_id
    AND membership.user_id = nexus.current_user_id()
    AND membership.status = 'active'
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION nexus.current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION nexus.current_workspace_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION nexus.current_user_role(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nexus.current_user_id() TO nexus_app;
GRANT EXECUTE ON FUNCTION nexus.current_workspace_id() TO nexus_app;
GRANT EXECUTE ON FUNCTION nexus.current_user_role(uuid) TO nexus_app;

ALTER TABLE nexus.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.users FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspaces FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspace_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspace_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.projects FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.task_brief_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.task_brief_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspace_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.workspace_events FORCE ROW LEVEL SECURITY;
ALTER TABLE nexus.security_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexus.security_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY users_read_self ON nexus.users
  FOR SELECT USING (id = nexus.current_user_id());

CREATE POLICY workspaces_read_member ON nexus.workspaces
  FOR SELECT USING (
    id = nexus.current_workspace_id()
    AND nexus.current_user_role(id) IS NOT NULL
  );

CREATE POLICY memberships_read_self ON nexus.workspace_memberships
  FOR SELECT USING (
    user_id = nexus.current_user_id()
    AND workspace_id = nexus.current_workspace_id()
  );

CREATE POLICY projects_read_member ON nexus.projects
  FOR SELECT USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IS NOT NULL
  );
CREATE POLICY projects_insert_editor ON nexus.projects
  FOR INSERT WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );
CREATE POLICY projects_update_editor ON nexus.projects
  FOR UPDATE
  USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  )
  WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );
CREATE POLICY projects_delete_admin ON nexus.projects
  FOR DELETE USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin')
  );

CREATE POLICY tasks_read_member ON nexus.tasks
  FOR SELECT USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IS NOT NULL
  );
CREATE POLICY tasks_insert_editor ON nexus.tasks
  FOR INSERT WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );
CREATE POLICY tasks_update_editor ON nexus.tasks
  FOR UPDATE
  USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  )
  WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );
CREATE POLICY tasks_delete_admin ON nexus.tasks
  FOR DELETE USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin')
  );

CREATE POLICY brief_versions_read_member ON nexus.task_brief_versions
  FOR SELECT USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IS NOT NULL
  );
CREATE POLICY brief_versions_insert_editor ON nexus.task_brief_versions
  FOR INSERT WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );

CREATE POLICY workspace_events_read_member ON nexus.workspace_events
  FOR SELECT USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IS NOT NULL
  );
CREATE POLICY workspace_events_insert_editor ON nexus.workspace_events
  FOR INSERT WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );

CREATE POLICY audit_read_admin ON nexus.security_audit_events
  FOR SELECT USING (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin')
  );
CREATE POLICY audit_insert_member ON nexus.security_audit_events
  FOR INSERT WITH CHECK (
    workspace_id = nexus.current_workspace_id()
    AND nexus.current_user_role(workspace_id) IN ('owner', 'admin', 'member')
  );

REVOKE ALL ON ALL TABLES IN SCHEMA nexus FROM PUBLIC;
GRANT SELECT ON nexus.users, nexus.workspaces, nexus.workspace_memberships TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON nexus.projects, nexus.tasks TO nexus_app;
GRANT SELECT, INSERT ON nexus.task_brief_versions, nexus.workspace_events, nexus.security_audit_events TO nexus_app;

COMMIT;
