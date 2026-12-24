#!/usr/bin/env bash
# Installs apt packages on a CI runner:  bash tools/ci-apt.sh <package>...
# The runner's default Ubuntu mirror now and then drops to tens of kilobytes a
# second (27 minutes for one release build), so every download has a time limit
# and the next attempt uses another mirror. Finished packages are kept.
set -euo pipefail

sources=()
for file in /etc/apt/sources.list /etc/apt/apt-mirrors.txt /etc/apt/sources.list.d/*; do
  if [ -f "$file" ]; then sources+=("$file"); fi
done

fetch() {
  sudo timeout "$1" apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 update &&
    sudo timeout "$1" apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 install -y --download-only "${@:2}"
}

if ! fetch 120 "$@"; then
  echo "::notice::The default Ubuntu mirror is too slow; using archive.ubuntu.com."
  sudo sed -i 's#azure\.archive\.ubuntu\.com#archive.ubuntu.com#g' "${sources[@]}"
  fetch 600 "$@"
fi
sudo apt-get install -y "$@"
