#!/bin/sh
# Deploy Proxio-X to Wasmer Edge using the account from `wasmer login`.
# No owner/username needs to be entered in app.yaml — the CLI asks once
# and defaults to your logged-in account.
set -eu

cd "$(dirname "$0")/.."

wasmer deploy --build-remote --no-persist-id "$@"

# Keep the committed manifest account-free: drop any owner/app_id lines
# the CLI appended during deploy. The owner is re-derived from the
# logged-in account on the next deploy.
if [ -f app.yaml ]; then
  sed -i.bak '/^owner:/d; /^app_id:/d' app.yaml && rm -f app.yaml.bak
fi
