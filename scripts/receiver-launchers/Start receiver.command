#!/bin/bash
# Finder launches may not inherit the PATH used by a terminal.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
receiver_dir="$(cd -- "$(dirname -- "$0")" && pwd)" || exit 1
cd "$receiver_dir" || exit 1

if ! command -v node >/dev/null 2>&1 || ! node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"; then
  printf '\nIMU Connect needs Node.js 20 or newer.\n'
  printf 'Install it from https://nodejs.org/en/download, then reopen this launcher.\n'
  printf '\nPress Return to close this window. '
  IFS= read -r receiver_reply
  exit 1
fi

node "./bridge/index.mjs" --open --source zigsim "$@"
receiver_exit=$?
if [ "$receiver_exit" -ne 0 ]; then
  printf '\nThe receiver could not start. Check the message above and README.txt.\n'
fi
printf '\nReceiver stopped. Press Return to close this window. '
IFS= read -r receiver_reply
exit "$receiver_exit"
