# Review Platform

This fork is being narrowed from Plannotator into a review-only product.

The primary flow is a local diff review workspace that can:

- review uncommitted or staged changes
- review a GitHub pull request or GitLab merge request by URL
- hand selected feedback back to an agent job
- submit review comments or approvals directly to the platform when reviewing a PR/MR

## Current Product Surface

The review app in [`apps/review`](apps/review) and the shared review runtime in [`packages/server/review.ts`](packages/server/review.ts) are now the primary entrypoints.

Top-level scripts are review-first:

```bash
bun install
bun run dev
bun run build
bun run review
```

`bun run review` builds the standalone UI and launches the review server.

## Review CLI

Examples:

```bash
bun run review
bun run --cwd apps/review serve --staged
bun run --cwd apps/review serve main..HEAD
bun run --cwd apps/review serve https://github.com/owner/repo/pull/123
```

Supported options:

- `--staged` reviews staged changes
- `--no-open` skips automatic browser open
- `--browser <name>` overrides the browser app or executable

## Focus

This repo still contains legacy plan, annotate, archive, and plugin code from the original Plannotator fork. Those paths are no longer part of the default build or top-level workflow. The active simplification work is centered on:

- [`apps/review`](apps/review)
- [`packages/review-editor`](packages/review-editor)
- [`packages/server/review.ts`](packages/server/review.ts)

## Notes

- The review UI still uses the existing annotation-based comment model while the product is being reduced.
- Agent job dispatch and direct PR review submission already exist in the review stack and remain in scope.
