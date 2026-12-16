-- #1863: the Rust backend ends a person's app access when an admin restores access, resets a password or a sign-in
-- method changes (identity::credentials), which reads and deletes Spring Authorization Server's consents and
-- authorizations. Those tables live in schema public, which V202612172800 closed to the Rust role on purpose (Flyway's
-- history and Spring Modulith's publications live there), so the Rust paths answered 500 "permission denied for
-- schema public". Rather than opening public again, these views give the Rust role exactly what it needs and nothing
-- else: a view reads and writes its table with its owner's rights, so vclubroom_dml needs nothing in public.
--   identity.oauth_consents        who consented to which app (no scopes);
--   identity.oauth_authorizations  whose authorization each is (never a token or a code);
--   identity.oauth_clients         an app's id and name (never its secret).
-- The first two are simple views of one table, so DELETE through them reaches the table; nothing is ever inserted or
-- updated through them. They go when the apps' OAuth moves to Rust (#597 E) and the tables move with it. They depend
-- on Spring Authorization Server's tables: a later change to those columns has to drop and recreate these views.
CREATE VIEW identity.oauth_consents AS
SELECT registered_client_id, principal_name FROM public.oauth2_authorization_consent;

CREATE VIEW identity.oauth_authorizations AS
SELECT id, registered_client_id, principal_name FROM public.oauth2_authorization;

CREATE VIEW identity.oauth_clients AS
SELECT id, client_name FROM public.oauth2_registered_client;

-- The Rust role gets exactly what it uses: SELECT and DELETE on the two it ends access with, SELECT on the apps' names.
-- Granted here (V202612081300's default privileges only follow the role that set them), and whatever else those
-- defaults gave is taken back.
GRANT SELECT, DELETE ON identity.oauth_consents, identity.oauth_authorizations TO vclubroom_dml;
GRANT SELECT ON identity.oauth_clients TO vclubroom_dml;
-- java-rollback-safe: only narrows the Rust role's rights on views created here; Java never uses them
REVOKE INSERT, UPDATE ON identity.oauth_consents, identity.oauth_authorizations FROM vclubroom_dml;
-- java-rollback-safe: as above, on the apps' names
REVOKE INSERT, UPDATE, DELETE ON identity.oauth_clients FROM vclubroom_dml;
