#!/usr/bin/env bash
# Ships the current work: checks, commit, push, signed release APK, GitHub release upload.
#
#   bash scripts/release.sh "Commit message"
#
# Stops at the first failure, so a broken build is never pushed or uploaded.
# Without a message the commit is just "0.N: Release" (the version bump and anything uncommitted).
set -euo pipefail

TAG="${RELEASE_TAG:-v1.1.1}"
APK="android/app/build/outputs/apk/release/app-release.apk"

cd "$(dirname "$0")/.."

echo "==> Checks"
npx tsc --noEmit -p .
npx eslint src __tests__ App.tsx --ext .ts,.tsx
npx jest --silent

echo "==> Version"
# Every release gets the next number: 0.10, 0.11, ... (shown in Settings, and the APK's version).
node -e '
const fs = require("fs");
const v = JSON.parse(fs.readFileSync("version.json", "utf8"));
v.release += 1;
fs.writeFileSync("version.json", JSON.stringify(v, null, 4) + "\n");
console.log("Version 0." + v.release);
'
VERSION="0.$(node -p 'require("./version.json").release')"

# The version bump is always committed, so every APK's number is in git too.
echo "==> Commit"
git add -A
git commit -m "$VERSION: ${1:-Release}" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>${CLAUDE_SESSION:+
Claude-Session: $CLAUDE_SESSION}"

echo "==> Build release APK"
(cd android && ./gradlew assembleRelease)

echo "==> Push"
git push -u origin "$(git rev-parse --abbrev-ref HEAD)"

echo "==> Upload to GitHub release $TAG"
gh release upload "$TAG" "$APK" --clobber

echo "==> Done: version $VERSION, $(ls -lh "$APK" | awk '{print $5}') APK uploaded to $TAG"
