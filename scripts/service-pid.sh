#!/usr/bin/env bash

is_reel_universe_pid() {
  local project_dir=$1 pid=$2 _executable entrypoint
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  {
    IFS= read -r -d '' _executable && IFS= read -r -d '' entrypoint
  } 2>/dev/null <"/proc/$pid/cmdline" || return 1
  # Accept the previous release during the entrypoint cutover.
  [[ "$entrypoint" == "$project_dir/server/index.js" || "$entrypoint" == "$project_dir/server/index.ts" ]]
}
