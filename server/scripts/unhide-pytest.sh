#!/usr/bin/env bash
# Reverses scripts/pytest.sh's packaging: pytest/run.sh is a self-extracting
# stub (stub code + __ARCHIVE__ marker + tar.gz of the original pytests/
# folder, appended by the hide step). This finds the marker, extracts the
# archive, and restores pytest/ to its original pre-hide contents.
set -e

HIDDEN_FILE="pytest/run.sh"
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

if [ ! -d ".restore_tmp/pytests" ]; then
  echo "ERROR: Archive did not contain the expected 'pytests/' folder."
  rm -rf .restore_tmp
  exit 1
fi

rm -rf pytest
mv .restore_tmp/pytests pytest
rmdir .restore_tmp

echo "Unhide complete — restored contents:"
ls pytest
