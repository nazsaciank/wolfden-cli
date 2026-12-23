# wolfden-cli

El CLI y la cripto del gestor de secrets **Wolfden Vault**, un vault zero-knowledge: el servidor guarda y entrega texto cifrado y llaves envueltas, y nunca ve un secret ni una llave en claro. El descifrado pasa en el cliente.

## Paquetes

| Paquete | Qué es |
| --- | --- |
| [`@wolfden-vault/core`](packages/core/README.md) | Cripto zero-knowledge y contrato de la API de máquinas. Isomórfico (navegador, Worker, Bun, Node). Subpaths: `crypto/*`, `protocol/*` y `seal`. |
| [`@wolfden-vault/cli`](packages/cli/README.md) | El binario `wolfden`: vincula una máquina, lee secrets desde una laptop o GitHub Actions y, con aprobación del dueño en la web, rota o escribe valores (`rotate`, `set`, `runs`). |

## Instalación

Con Bun:

```bash
bun add -g @wolfden-vault/cli
# o sin instalar:
bunx @wolfden-vault/cli --version
```

Sin Bun, o en Windows, usá los binarios de [Releases](https://github.com/nazsaciank/wolfden-cli/releases):

| Plataforma | Archivo |
| --- | --- |
| macOS Apple Silicon | `wolfden-darwin-arm64` |
| macOS Intel | `wolfden-darwin-x64` |
| Linux x64 | `wolfden-linux-x64` |
| Linux arm64 | `wolfden-linux-arm64` |
| Windows x64 | `wolfden-windows-x64.exe` |

Los comandos y el uso están en el [README del CLI](packages/cli/README.md).

## Verificar un binario

Verificá siempre antes de ejecutar. Reemplazá la versión y el archivo por los tuyos:

```bash
VERSION=1.1.0
curl --fail --proto '=https' -LO "https://github.com/nazsaciank/wolfden-cli/releases/download/v${VERSION}/wolfden-linux-x64"
curl --fail --proto '=https' -LO "https://github.com/nazsaciank/wolfden-cli/releases/download/v${VERSION}/SHA256SUMS"

# hash (en macOS: shasum -a 256 -c)
sha256sum -c SHA256SUMS --ignore-missing

# procedencia: el binario salió del workflow de release de este repo
gh attestation verify wolfden-linux-x64 \
  --repo nazsaciank/wolfden-cli \
  --signer-workflow nazsaciank/wolfden-cli/.github/workflows/release.yml

chmod +x wolfden-linux-x64 && mv wolfden-linux-x64 /usr/local/bin/wolfden
```

En Windows compará a mano `(Get-FileHash .\wolfden-windows-x64.exe -Algorithm SHA256).Hash` con la línea de `SHA256SUMS`.

## GitHub Actions

Para instalar el CLI en un workflow, usá la action de este repo **pineada por SHA de commit** (nunca por tag o rama):

```yaml
permissions:
  id-token: write
  contents: read

steps:
  - uses: nazsaciank/wolfden-cli/setup@<sha de 40 caracteres>
    with:
      version: 1.1.0

  - name: Leer secrets
    env:
      WOLFDEN_KEY: ${{ secrets.WOLFDEN_KEY }}
      WOLFDEN_SERVER: https://tu-vault
    run: wolfden run -- ./scripts/deploy.sh
```

La action descarga el binario de la versión pedida (`version`) y verifica su hash antes de dejarlo en el `PATH`.

**Qué SHA fijar:** el del commit "setup: hashes de vX.Y.Z" que se mergea después de cada release. El del tag todavía no tiene los hashes, así que no sirve para esa versión.

Si preferís no usar la action, instalá a mano verificando el hash y la procedencia:

```yaml
- name: Instalar wolfden
  env:
    GH_TOKEN: ${{ github.token }}
  run: |
    curl --fail --proto '=https' -LO https://github.com/nazsaciank/wolfden-cli/releases/download/v1.1.0/wolfden-linux-x64
    curl --fail --proto '=https' -LO https://github.com/nazsaciank/wolfden-cli/releases/download/v1.1.0/SHA256SUMS
    sha256sum -c SHA256SUMS --ignore-missing
    gh attestation verify wolfden-linux-x64 --repo nazsaciank/wolfden-cli --signer-workflow nazsaciank/wolfden-cli/.github/workflows/release.yml
    chmod +x wolfden-linux-x64 && sudo mv wolfden-linux-x64 /usr/local/bin/wolfden
```

El vínculo de un repo, los eventos permitidos y las demás precauciones están en el [README del CLI](packages/cli/README.md#github-actions).

## Versionado

Una sola versión para `core`, `cli` y los binarios, con semver:

- **Mayor** sólo si algo ya guardado deja de abrirse, o un CLI ya vinculado deja de andar sin volver a vincular (por ejemplo, un cambio del formato del sobre cifrado o de la credencial).
- **Menor** si el cambio sólo exige actualizar el CLI, o suma capacidades.
- **Parche** para arreglos que no tocan contrato.

## Publicar una versión

Sólo el dueño publica. Cada versión sale de un tag y de un workflow que pide su aprobación:

1. `bun run version:set x.y.z` y commit en `main` (pusheado).
2. `bun run release`: verifica precondiciones, crea y pushea el tag anotado, espera el workflow, te pide aprobar el environment `release` y verifica lo publicado (npm con atestación, los seis assets, sha256 y `gh attestation verify`). Después te muestra el PR de hashes de la action `setup`, lo mergea si confirmás e imprime la línea `uses:` para fijar.
3. Primera vez: `bun run first-release` encadena todo (chequeo público, repo de GitHub, runners, placeholders de npm, release y deprecación de placeholders). Se puede volver a correr si se corta; con `--dry-run` sólo lee.

Si GitHub no asigna runner de macOS, el release sigue con un aviso y la prueba de macOS se repite después con `bun run cli:check-runners --only macos-latest`.

Criterio de semver: ver [Versionado](#versionado).

## Desarrollo

Convenciones, estructura y reglas de seguridad en [AGENTS.md](AGENTS.md). Comandos habituales: `bun install --frozen-lockfile`, `bun run build`, `bun run test`, `bun run typecheck`, `bun run check:public --history`.

Vulnerabilidades: ver [SECURITY.md](SECURITY.md).

## Licencia

Apache-2.0. Ver [LICENSE](LICENSE).
