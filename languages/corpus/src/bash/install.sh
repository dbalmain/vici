#!/bin/bash
# Install dependencies on Debian or macOS.

set -e

OS="$(uname -s)"
PACKAGES="git curl jq"

install_debian() {
    sudo apt-get update -qq
    sudo apt-get install -y $PACKAGES
}

install_macos() {
    if ! command -v brew >/dev/null 2>&1; then
        /bin/bash -c "$(curl -fsSL https://brew.sh/install.sh)"
    fi
    brew install $PACKAGES
}

case "$OS" in
    Linux*)  install_debian ;;
    Darwin*) install_macos ;;
    *)       echo "unsupported OS: $OS" >&2; exit 1 ;;
esac

mkdir -p ~/.config/tool && \
    curl -fsSL -o ~/.config/tool/config.json \
    https://example.com/config.json

echo "installed $(git --version | cut -d' ' -f3)"
