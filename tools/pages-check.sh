#!/usr/bin/env bash
# Only invoked by the manual Pages workflow. Query current main and every status of this SHA's CI.
set -euo pipefail
[[ "$GITHUB_REF" == refs/heads/main ]] || { echo "Deploy only from main" >&2; exit 1; }
MAIN_SHA="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)"
export MAIN_SHA
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=main&head_sha=$GITHUB_SHA&per_page=100" |
  node tools/release.mjs select
