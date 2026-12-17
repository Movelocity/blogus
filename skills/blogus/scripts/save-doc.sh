#!/usr/bin/env bash
set -euo pipefail

REMOTE_NAME="${BLOGUS_SAVED_REMOTE:-prod}"
WEB_BASE="${BLOGUS_SAVED_HOST:-https://hollway.top}"

DIR_PATH=""
DOC_PATH=""
TITLE=""
TAGS=""
EXCERPT=""
INPUT_FILE=""
OVERWRITE="false"

usage() {
  cat >&2 <<'EOF'
Usage:
  # Create new doc (server assigns 6-char base36 slug):
  save-doc.sh --dir "/saved/<categorySlug>" --title "<informative title>" [options]

  # Update existing doc:
  save-doc.sh --path "/saved/<categorySlug>/<docSlug>" --overwrite --title "<title>" [options]

Options:
  --dir <parentPath>   Target category folder under /saved/ (exactly 1 level: /saved/<category>)
  --path <docPath>     Existing document path under /saved/<category>/<doc>
  --title <title>      Self-explanatory display title (required)
  --tags <tags>        Comma-separated tags (optional)
  --excerpt <text>     One-sentence summary (optional)
  --file <localFile>   Read Markdown body from file; omit to read from stdin
  --overwrite          Required when updating an existing document via --path
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      DIR_PATH="${2:-}"
      shift 2
      ;;
    --path)
      DOC_PATH="${2:-}"
      shift 2
      ;;
    --title)
      TITLE="${2:-}"
      shift 2
      ;;
    --tags)
      TAGS="${2:-}"
      shift 2
      ;;
    --excerpt)
      EXCERPT="${2:-}"
      shift 2
      ;;
    --file)
      INPUT_FILE="${2:-}"
      shift 2
      ;;
    --overwrite)
      OVERWRITE="true"
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage
      ;;
  esac
done

if [[ -z "${TITLE}" ]] || [[ -z "${DIR_PATH}" && -z "${DOC_PATH}" ]]; then
  echo "ERROR: --title and either --dir or --path are required." >&2
  usage
fi

TITLE_LOWER="$(printf '%s' "${TITLE}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
case "${TITLE_LOWER}" in
  note|notes|doc|docs|temp|tmp|test|collect|collect[0-9]*|untitled|readme|记录|开发记录|文档|新建文档)
    echo "ERROR: Title '${TITLE}' is too generic. Use an informative title describing the topic/workflow." >&2
    exit 1
    ;;
esac

if ! command -v blogus-cli >/dev/null 2>&1; then
  echo "ERROR: blogus-cli not found in PATH." >&2
  exit 1
fi

if [[ -n "${DIR_PATH}" ]]; then
  DIR_PATH="${DIR_PATH%/}"
  if [[ "${DIR_PATH}" != /saved/* ]]; then
    echo "ERROR: --dir must be a 1-level category folder under /saved/ (got '${DIR_PATH}')." >&2
    exit 1
  fi
  REL_DIR="${DIR_PATH#/saved/}"
  IFS='/' read -r -a DIR_SEGS <<< "${REL_DIR}"
  if [[ "${#DIR_SEGS[@]}" -ne 1 ]]; then
    echo "ERROR: Expected exactly 1-level folder /saved/<category>, got '${DIR_PATH}'." >&2
    exit 1
  fi

  CMD=(blogus-cli -R "${REMOTE_NAME}" write --in "${DIR_PATH}" -t "${TITLE}")
else
  DOC_PATH="${DOC_PATH%/}"
  DOC_PATH="${DOC_PATH%.md}"
  if [[ "${DOC_PATH}" != /saved/* ]]; then
    echo "ERROR: --path must start with '/saved/' (got '${DOC_PATH}')." >&2
    exit 1
  fi
  REL_PATH="${DOC_PATH#/saved/}"
  IFS='/' read -r -a SEGMENTS <<< "${REL_PATH}"
  if [[ "${#SEGMENTS[@]}" -ne 2 ]]; then
    echo "ERROR: Expected /saved/<category>/<doc>, got '${DOC_PATH}'." >&2
    exit 1
  fi

  if blogus-cli -R "${REMOTE_NAME}" stat "${DOC_PATH}" --json >/dev/null 2>&1; then
    if [[ "${OVERWRITE}" != "true" ]]; then
      echo "ERROR: '${DOC_PATH}' already exists. Read it with 'blogus-cli -R ${REMOTE_NAME} cat \"${DOC_PATH}\"' and pass --overwrite." >&2
      exit 1
    fi
  fi

  CMD=(blogus-cli -R "${REMOTE_NAME}" write "${DOC_PATH}" -t "${TITLE}")
fi

if [[ -n "${TAGS}" ]]; then
  CMD+=(--tags "${TAGS}")
fi
if [[ -n "${EXCERPT}" ]]; then
  CMD+=(--excerpt "${EXCERPT}")
fi
if [[ -n "${INPUT_FILE}" ]]; then
  CMD+=(-f "${INPUT_FILE}")
fi
CMD+=(--json)

RES_JSON="$("${CMD[@]}")"
FINAL_PATH="$(printf '%s' "${RES_JSON}" | node -e 'const fs=require("fs"); const r=JSON.parse(fs.readFileSync(0,"utf8")); console.log(r.path);')"
echo "Saved: ${FINAL_PATH}"
echo "URL: ${WEB_BASE%/}/spaces${FINAL_PATH}"
