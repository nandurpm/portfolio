#!/usr/bin/env bash
# Fail closed when automatic branch pushes cannot establish release existence.
set -euo pipefail
version="${1:?Expected Tracker version}"
if [[ "$GITHUB_EVENT_NAME" == "push" && "$GITHUB_REF_TYPE" == "branch" ]]; then
  # Check repository visibility first: inaccessible repositories can also return 404.
  if ! gh api "repos/$GITHUB_REPOSITORY" >/dev/null 2>&1; then
    echo "Unable to verify repository access. Release not attempted." >&2
    exit 1
  fi
  if response=$(gh api --include "repos/$GITHUB_REPOSITORY/releases/tags/tracker-v$version" 2>/dev/null); then
    echo "release_needed=false" >> "$GITHUB_OUTPUT"
    echo "Release tracker-v$version already exists. No new APK or EXE needed."
    exit 0
  fi
  # Only an explicit GitHub HTTP 404 establishes that the release is absent.
  # No response body, headers, or credentials are printed.
  status=$(printf '%s\n' "$response" | grep -m1 '^HTTP/' || true)
  if [[ ! "$status" =~ ^HTTP/[0-9.]+[[:space:]]404([[:space:]]|$) ]]; then
    echo "Unable to determine release existence. Release not attempted." >&2
    exit 1
  fi
fi
echo "release_needed=true" >> "$GITHUB_OUTPUT"
echo "Release build requested for tracker-v$version."
