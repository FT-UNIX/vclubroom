#!/bin/sh
# E61-S02: no proxy secret, no nginx. Without it every caller of the Rust backend would silently be anonymous.
# Runs before the templates are filled in (20-envsubst-on-templates.sh); deploy/deploy.sh generates the value.
if [ "${#BACKEND_RS_PROXY_SECRET}" -lt 16 ]; then
  echo "$0: BACKEND_RS_PROXY_SECRET is missing or shorter than 16 characters" >&2
  exit 1
fi
