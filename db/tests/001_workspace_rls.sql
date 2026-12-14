\set ON_ERROR_STOP on

BEGIN;
INSERT INTO nexus.users (id, username, username_normalized, password_hash) VALUES
  ('11111111-1111-4111-8111-111111111111', 'owner_one', 'owner_one', repeat('a', 128)),
  ('22222222-2222-4222-8222-222222222222', 'owner_two', 'owner_two', repeat('b', 128)),
  ('33333333-3333-4333-8333-333333333333', 'viewer_one', 'viewer_one', repeat('c', 128)),
  ('44444444-4444-4444-8444-444444444444', 'admin_one', 'admin_one', repeat('d', 128)),
  ('55555555-5555-4555-8555-555555555555', 'member_one', 'member_one', repeat('e', 128));

INSERT INTO nexus.workspaces (id, name, owner_id) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Workspace One', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Workspace Two', '22222222-2222-4222-8222-222222222222');

INSERT INTO nexus.workspace_memberships (workspace_id, user_id, role, status, joined_at) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'owner', 'active', now()),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'owner', 'active', now()),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333', 'viewer', 'active', now()),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '44444444-4444-4444-8444-444444444444', 'admin', 'active', now()),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '55555555-5555-4555-8555-555555555555', 'member', 'active', now());

INSERT INTO nexus.projects (workspace_id, id, name, created_by) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Project One', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'Project Two', '22222222-2222-4222-8222-222222222222'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '77777777-7777-4777-8777-777777777777', 'Admin Deletable Project', '11111111-1111-4111-8111-111111111111');

INSERT INTO nexus.tasks (workspace_id, id, project_id, created_by, title) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', 'Task One'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', '22222222-2222-4222-8222-222222222222', 'Task Two');
COMMIT;

BEGIN;
SET LOCAL ROLE nexus_app;
SELECT set_config('nexus.user_id', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('nexus.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

DO $$
DECLARE
  visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM nexus.users;
  IF visible_count <> 1 THEN RAISE EXCEPTION 'users RLS leaked rows: %', visible_count; END IF;
  SELECT count(*) INTO visible_count FROM nexus.workspaces;
  IF visible_count <> 1 THEN RAISE EXCEPTION 'workspace RLS returned % rows', visible_count; END IF;
  SELECT count(*) INTO visible_count FROM nexus.workspace_memberships;
  IF visible_count <> 1 THEN RAISE EXCEPTION 'membership RLS leaked rows: %', visible_count; END IF;
  SELECT count(*) INTO visible_count FROM nexus.projects;
  IF visible_count <> 2 THEN RAISE EXCEPTION 'project RLS leaked rows or hid own project: %', visible_count; END IF;
  SELECT count(*) INTO visible_count FROM nexus.tasks;
  IF visible_count <> 1 THEN RAISE EXCEPTION 'task RLS leaked rows: %', visible_count; END IF;
END
$$;

SELECT set_config('nexus.workspace_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
DO $$
DECLARE
  visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM nexus.projects;
  IF visible_count <> 0 THEN RAISE EXCEPTION 'cross-workspace project read leaked % rows', visible_count; END IF;
  SELECT count(*) INTO visible_count FROM nexus.tasks;
  IF visible_count <> 0 THEN RAISE EXCEPTION 'cross-workspace task read leaked % rows', visible_count; END IF;
END
$$;

DO $$
BEGIN
  INSERT INTO nexus.tasks (workspace_id, id, project_id, created_by, title)
  VALUES (
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    '99999999-9999-4999-8999-999999999999',
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    '11111111-1111-4111-8111-111111111111',
    'Cross-tenant write must fail'
  );
  RAISE EXCEPTION 'cross-workspace insert unexpectedly succeeded';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END
$$;

SELECT set_config('nexus.user_id', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('nexus.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

INSERT INTO nexus.tasks (workspace_id, id, project_id, created_by, title, brief, plan)
VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '99999999-9999-4999-8999-999999999999',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  '11111111-1111-4111-8111-111111111111',
  'Owner-created task',
  '{"goal":"RLS integration test"}'::jsonb,
  '[]'::jsonb
);

INSERT INTO nexus.security_audit_events (
  workspace_id, id, actor_id, request_id, event_type, decision, tool_category, previous_hash, record_hash
) VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '88888888-8888-4888-8888-888888888888',
  '11111111-1111-4111-8111-111111111111',
  '77777777-7777-4777-8777-777777777777',
  'agent.tool.authorization_denied',
  'denied',
  'shell',
  repeat('0', 64),
  repeat('1', 64)
);

DO $$
BEGIN
  UPDATE nexus.security_audit_events
    SET decision = 'allowed'
    WHERE id = '88888888-8888-4888-8888-888888888888';
  RAISE EXCEPTION 'audit record was unexpectedly mutable';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END
$$;

SELECT set_config('nexus.user_id', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('nexus.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

DO $$
DECLARE
  visible_count integer;
  affected integer;
BEGIN
  SELECT count(*) INTO visible_count FROM nexus.tasks;
  IF visible_count <> 2 THEN RAISE EXCEPTION 'viewer task read returned % rows', visible_count; END IF;

  UPDATE nexus.tasks
    SET title = 'viewer must not edit'
    WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'viewer unexpectedly updated a task'; END IF;

  SELECT count(*) INTO visible_count FROM nexus.security_audit_events;
  IF visible_count <> 0 THEN RAISE EXCEPTION 'viewer can read restricted audit records'; END IF;
END
$$;

DO $$
BEGIN
  INSERT INTO nexus.tasks (workspace_id, id, project_id, created_by, title)
  VALUES (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '66666666-6666-4666-8666-666666666666',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    '33333333-3333-4333-8333-333333333333',
    'Viewer write must fail'
  );
  RAISE EXCEPTION 'viewer insert unexpectedly succeeded';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END
$$;

SELECT set_config('nexus.user_id', '55555555-5555-4555-8555-555555555555', true);
SELECT set_config('nexus.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

DO $$
DECLARE
  affected integer;
BEGIN
  UPDATE nexus.tasks
    SET title = 'member can edit'
    WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'member could not update own workspace task'; END IF;

  DELETE FROM nexus.tasks
    WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'member unexpectedly deleted a task'; END IF;

  INSERT INTO nexus.tasks (workspace_id, id, project_id, created_by, title)
  VALUES (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '66666666-6666-4666-8666-666666666666',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    '55555555-5555-4555-8555-555555555555',
    'Member-created task'
  );
END
$$;

SELECT set_config('nexus.user_id', '44444444-4444-4444-8444-444444444444', true);
SELECT set_config('nexus.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

DO $$
DECLARE
  visible_count integer;
  affected integer;
BEGIN
  SELECT count(*) INTO visible_count FROM nexus.security_audit_events;
  IF visible_count <> 1 THEN RAISE EXCEPTION 'admin cannot read security audit events'; END IF;

  DELETE FROM nexus.projects
    WHERE id = '77777777-7777-4777-8777-777777777777';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'admin could not delete a project'; END IF;
END
$$;

ROLLBACK;
