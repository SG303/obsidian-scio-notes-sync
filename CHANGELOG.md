# Changelog

All notable changes to Scio Notes are documented here in English.
Versions follow Semantic Versioning. This plugin is versioned independently
from the Scio application. Public releases are recorded in dated sections below.

## [Unreleased]

## [0.2.0] - 2026-12-30

### Added

- Optional read-only Scio API key support (`Authorization: Bearer`) in plugin
  settings, bound to the exact normalized server origin, with clear HTTP 401/403
  errors and clean mid-sync abort on authentication failures. Create the key in
  Scio 0.22.0 or later under **Settings → Account → API keys**.

### Changed

- Development now requires Node.js 26+ (was 22.13+); CI uses Node.js 26.
- Releases are now published when a new version is merged to `main`, instead of
  by pushing a tag by hand.

## [0.1.1] - 2026-11-08

### Changed

- Refresh the README for the published repository: document private-install
  updates, clarify optional Tailscale use and legacy filename migration, and
  distinguish the owner's successful Android test from pending desktop testing.

## [0.1.0] - 2026-11-05

### Added

- One-way imports of Scio subject notes and images for offline reference.
- Manual sync, open/resume sync and configurable foreground polling.
- Local-edit protection, per-note retries and visible sync status.
- Desktop and Android installation instructions and sync regression tests.
- Title-only filenames, with ID suffixes only for occupied names, and safe
  migration of legacy filenames on the next sync.
- Standalone repository setup, Obsidian lint checks and explicit tag-triggered
  releases with individually downloadable plugin assets.

### Upgrade notes

- Keep the plugin ID `scio-notes` and retain `data.json` when updating an existing
  private installation. Server data and local annotations are never uploaded.
- Manual check: sync a saved note with an image, disconnect Scio and open both;
  reconnect, update the source and sync again; local edits must remain untouched.

### Validation

- The owner confirmed that the Android test of the updated plugin succeeded.
- Automated checks cover sync behavior, version consistency, archive isolation
  and builds. Desktop behavior has not been manually verified in Obsidian.
