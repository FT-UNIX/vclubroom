# The database migrations, run outside Java (#1604, Java-off step 1): the Flyway CLI with the same migration files as
# Java's Flyway (backend/src/main/resources/db/migration) and the same settings (deploy/flyway.toml mirrors
# application.yml's spring.flyway; CI checks the two agree). deploy/deploy.sh runs it once per deploy, before the
# backends start; compose's `migrate` service. Built from the repository root (release.yml); its own ignore file
# (Dockerfile.dockerignore) lets in only the two things it copies.
# Same Flyway as Java's (12.11.0, Spring Boot's), pinned by digest.
FROM flyway/flyway:12.11.0@sha256:d24a5083a9d423bbbd5b8faa49819b6211740efef9c9d4c9d5d6307788952936
COPY backend/src/main/resources/db/migration /flyway/sql
COPY deploy/flyway.toml /flyway/conf/flyway.toml
# Flyway calls home unless told not to: no telemetry, no check for a newer version (it runs on a network with no way
# out anyway).
ENV REDGATE_DISABLE_TELEMETRY=true
ENTRYPOINT ["flyway", "-skipCheckForUpdate"]
CMD ["info"]
