#!/usr/bin/env bash
set -euo pipefail

REMOTE_NAME="${BLOGUS_REMOTE:-prod}"
EXPECTED_HOST="${BLOGUS_EXPECTED_HOST:-https://hollway.top}"
SPACE_PATH="${1:-}"
CONFIG_PATH="${HOME}/.blogus-cli/config.json"

if ! command -v blogus-cli >/dev/null 2>&1; then
  echo "ERROR: blogus-cli not found in PATH." >&2
  exit 1
fi

if [[ ! -f "${CONFIG_PATH}" ]]; then
  echo "ERROR: ${CONFIG_PATH} does not exist. Run 'blogus-cli -R ${REMOTE_NAME} login' first." >&2
  exit 1
fi

ACTUAL_REMOTE="$(node -e '
const fs = require("fs");
const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const r = process.argv[2];
const target = (c.remotes && c.remotes[r] && c.remotes[r].apiBaseUrl) || c.apiBaseUrl || "";
console.log(target.replace(/\/+$/, ""));
' "${CONFIG_PATH}" "${REMOTE_NAME}")"

EXPECTED_CLEAN="${EXPECTED_HOST%/}"
echo "Remote (${REMOTE_NAME}): ${ACTUAL_REMOTE}"

if [[ "${ACTUAL_REMOTE}" != "${EXPECTED_CLEAN}" ]]; then
  echo "ERROR: Remote '${REMOTE_NAME}' mismatch! Expected '${EXPECTED_CLEAN}', got '${ACTUAL_REMOTE}'." >&2
  exit 1
fi

USER_JSON="$(blogus-cli -R "${REMOTE_NAME}" whoami)"
USER_EMAIL="$(printf '%s' "${USER_JSON}" | node -e 'const fs=require("fs"); const u=JSON.parse(fs.readFileSync(0,"utf8")); console.log(`${u.email} (${u.role})`);')"
echo "Authenticated as: ${USER_EMAIL}"

if [[ -n "${SPACE_PATH}" ]]; then
  if ! blogus-cli -R "${REMOTE_NAME}" stat "${SPACE_PATH}" --json >/dev/null 2>&1; then
    echo "ERROR: Space '${SPACE_PATH}' is not accessible on ${ACTUAL_REMOTE}." >&2
    exit 1
  fi
  echo "Existing entries under ${SPACE_PATH}:"
  blogus-cli -R "${REMOTE_NAME}" ls "${SPACE_PATH}"
fi
