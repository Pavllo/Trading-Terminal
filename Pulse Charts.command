#!/bin/zsh -il
# Double-click on a Mac to start Pulse Charts. Same as running "npm start" in this folder.
cd "${0:A:h}"
if ! command -v node >/dev/null; then
  echo "Pulse Charts needs Node.js 20.19 or newer. Get it from https://nodejs.org and try again."
  read -k 1 "?Press any key to close."
  exit 1
fi
exec node dist/server/index.js --open
