#!/usr/bin/env bash
set -euo pipefail

[[ $# == 2 ]] || exit 2
export HERDR_PROJECT_DIR=$1
script=$2
[[ $script == /* ]] || script="$HERDR_PROJECT_DIR/$script"
unset HERDR_ENV HERDR_PANE_ID HERDR_SOCKET_PATH HERDR_TAB_ID HERDR_WORKSPACE_ID

if worktree=$(git rev-parse --show-toplevel 2>/dev/null); then
	cd -- "$worktree"
fi
export HERDR_WORKTREE_DIR
HERDR_WORKTREE_DIR=$(pwd -P)
exec bash -- "$script"
