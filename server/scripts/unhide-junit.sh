#!/usr/bin/env bash
# Reverses scripts/junit.sh's packaging: junit/junit.sh is a self-extracting
# stub (stub code + __ARCHIVE__ marker + tar.gz of the original junits/
# folder, appended by the hide step). This finds the marker, extracts the
# archive, and restores junit/ to its original pre-hide contents.
set -e

HIDDEN_FILE="junit/junit.sh"
if [ ! -f "$HIDDEN_FILE" ]; then
  echo "ERROR: '$HIDDEN_FILE' not found — this project isn't packaged (nothing to unhide)."
  exit 1
fi

SKIP=$(awk '/^__ARCHIVE__/ { print NR + 1; exit 0; }' "$HIDDEN_FILE")
if [ -z "$SKIP" ]; then
  echo "ERROR: No __ARCHIVE__ marker found in '$HIDDEN_FILE' — this file isn't a packaged artifact."
  exit 1
fi

rm -rf .restore_tmp
mkdir -p .restore_tmp
tail -n +"$SKIP" "$HIDDEN_FILE" | tar -zpx -C .restore_tmp

if [ ! -d ".restore_tmp/junits" ]; then
  echo "ERROR: Archive did not contain the expected 'junits/' folder."
  rm -rf .restore_tmp
  exit 1
fi

rm -rf junit
mv .restore_tmp/junits junit
rmdir .restore_tmp

echo "Unhide complete — restored contents:"
ls junit
