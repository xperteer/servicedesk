#!/usr/bin/env bash
# Baut die Agent-Dateien für Windows (amd64) und Linux (amd64, arm64) samt manifest.json (Version, Größe, SHA-256).
# Aufruf: agent/build.sh <Zielverzeichnis> [Version] – ohne Version gilt agent/VERSION.
# Verwendet vom Dockerfile (die Dateien liegen dann im ServiceDesk zum Download und für die automatische
# Aktualisierung), von .github/workflows/agent.yml (Release) und von der Prüfung.
set -euo pipefail
cd "$(dirname "$0")"
out="${1:?Zielverzeichnis fehlt}"
version="${2:-$(tr -d '[:space:]' < VERSION)}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Version muss X.Y.Z lauten: '$version'" >&2; exit 1; }
mkdir -p "$out"
out="$(cd "$out" && pwd)"
export CGO_ENABLED=0
ldflags="-s -w -X main.Version=${version}"
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "$ldflags" -o "$out/xperteer-agent.exe" ./cmd/xperteer-agent
GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$ldflags" -o "$out/xperteer-agent-linux-amd64" ./cmd/xperteer-agent
GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "$ldflags" -o "$out/xperteer-agent-linux-arm64" ./cmd/xperteer-agent
cd "$out"
sha256sum xperteer-agent.exe xperteer-agent-linux-amd64 xperteer-agent-linux-arm64 > SHA256SUMS
{
  printf '{"version":"%s","files":{' "$version"
  sep=""
  for f in xperteer-agent.exe xperteer-agent-linux-amd64 xperteer-agent-linux-arm64; do
    printf '%s"%s":{"sha256":"%s","size":%s}' "$sep" "$f" "$(sha256sum "$f" | cut -d' ' -f1)" "$(stat -c %s "$f")"
    sep=","
  done
  printf '}}\n'
} > manifest.json
cat manifest.json
