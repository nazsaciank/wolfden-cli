#!/usr/bin/env bash
# Uso: verify.sh <archivo> <versión> <asset> <versions.json>
# Sale 0 sólo si el sha256 del archivo coincide con versions.json[versión][asset].
set -euo pipefail

if [ "$#" -ne 4 ]; then
	echo "uso: verify.sh <archivo> <versión> <asset> <versions.json>" >&2
	exit 2
fi
file="$1"
version="$2"
asset="$3"
versions="$4"

command -v jq >/dev/null 2>&1 || {
	echo "falta jq (viene en los runners de GitHub; instalalo para usar la action en otro entorno)" >&2
	exit 2
}
[ -f "$file" ] || {
	echo "no existe el archivo descargado: $file" >&2
	exit 1
}
[ -f "$versions" ] || {
	echo "no existe $versions" >&2
	exit 1
}

if [ "$(jq -r --arg v "$version" 'has($v)' "$versions")" != "true" ]; then
	echo "la versión $version no está en versions.json: no se instala un binario sin hash embebido" >&2
	exit 1
fi

expected="$(jq -r --arg v "$version" --arg a "$asset" '.[$v][$a] // empty' "$versions")"
if [ -z "$expected" ]; then
	echo "el asset $asset no está en versions.json para la versión $version" >&2
	exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
	actual="$(sha256sum "$file" | cut -d' ' -f1)"
else
	actual="$(shasum -a 256 "$file" | cut -d' ' -f1)"
fi

if [ "$actual" != "$expected" ]; then
	echo "el sha256 de $asset no coincide: esperado $expected, obtenido $actual" >&2
	exit 1
fi
echo "OK sha256 de $asset verificado"
