set shell := ["bash", "-euo", "pipefail", "-c"]

# The dev build gets its own name and identifier (tauri.dev.conf.json), so its
# data, logs and single-instance lock are apart from the release app's.
dev_config := "src-tauri/tauri.dev.conf.json"

default:
    @just --list

# Run from source with live reload, as "Block List Dev"; runs beside the installed app.
dev:
    bun install --frozen-lockfile
    bun tauri dev --config {{dev_config}}

# Build the release app and swap it into /Applications as "Block List", in place.
install:
    scripts/install prod

# Same for "Block List Dev": a debug build with the debug tools, installed beside the release.
install-dev:
    scripts/install dev
