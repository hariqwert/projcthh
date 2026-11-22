#!/usr/bin/env bash
# ==============================================================================
# Stalker Pro 2.0 — Automated Git Deployment & Validation Script
# Validates architecture/build, commits staged changes, and pushes to Git remote.
# Usage:
#   ./scripts/deploy-git.sh [remote_url] [branch]
#   GITHUB_TOKEN=ghp_xxx ./scripts/deploy-git.sh https://github.com/hariqwert/stalker-pro-2.0.git main
# ==============================================================================
set -euo pipefail

REMOTE_URL="${1:-${GIT_REMOTE_URL:-https://github.com/hariqwert/stalker-pro-2.0.git}}"
BRANCH="${2:-main}"

echo "=============================================================="
echo "🚀 Stalker Pro 2.0 — Git & CI/CD Deployment Pipeline"
echo "=============================================================="

echo "1️⃣  Running TypeScript build & lint checks..."
npm run lint
npm run build

echo "2️⃣  Running Architecture & Specification Validator..."
node scripts/ci-validate.js

git config --global --add safe.directory "$(pwd)" || true
git config --global --add safe.directory '*' || true

if [ ! -d ".git" ]; then
  echo "3️⃣  Initializing Git repository on branch '$BRANCH'..."
  git init -b "$BRANCH"
fi

git config user.name "${GIT_AUTHOR_NAME:-Stalker Pro CI}"
git config user.email "${GIT_AUTHOR_EMAIL:-sindhukaruna55@gmail.com}"

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REMOTE_URL"
else
  git remote add origin "$REMOTE_URL"
fi

echo "4️⃣  Staging and committing repository files..."
git add -A
if ! git diff --cached --quiet; then
  git commit -m "feat(release): deploy Stalker Pro 2.0 with CI/CD pipeline & zero-cache architecture"
else
  echo "ℹ️  Working tree already clean and committed."
fi

if [ -n "${GITHUB_TOKEN:-}" ]; then
  AUTH_URL="$(echo "$REMOTE_URL" | sed "s#https://#https://x-access-token:${GITHUB_TOKEN}@#")"
  echo "5️⃣  Pushing branch '$BRANCH' to remote repository..."
  git push -u "$AUTH_URL" "$BRANCH" --force
  echo "✅ Successfully pushed to $REMOTE_URL ($BRANCH)"
else
  echo "ℹ️  Local Git repository is committed and ready on branch '$BRANCH' -> $REMOTE_URL"
  echo "   To push to GitHub, run: GITHUB_TOKEN=<your_token> ./scripts/deploy-git.sh"
fi
