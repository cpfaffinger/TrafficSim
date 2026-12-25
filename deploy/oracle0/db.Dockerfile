# PostGIS for arm64: postgis/postgis is published for amd64 only, the PostgreSQL apt repository of the
# official image has the package for both.
FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-17-postgis-3
