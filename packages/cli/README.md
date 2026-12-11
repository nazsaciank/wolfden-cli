# wolfden (CLI)

`wolfden` lee secrets de tu vault desde una laptop o desde GitHub Actions, sin que el servidor vea nunca un secret en claro. La máquina tiene su propia identidad: el server le entrega el texto cifrado y una copia de la llave sellada para ella, y el descifrado pasa en tu equipo.

Es **sólo lectura**: no crea, edita ni borra secrets. Los items con confirmación al revelar (`confirmOnReveal`) no se entregan a máquinas.

## Instalación

Los binarios están en [GitHub Releases](https://github.com/nazsaciank/wolfden-vault/releases) (tag `cli-v<versión>`), con un archivo `SHA256SUMS`. Verificá siempre el hash antes de ejecutar.

| Plataforma | Archivo |
| --- | --- |
| macOS Apple Silicon | `wolfden-darwin-arm64` |
| macOS Intel | `wolfden-darwin-x64` |
| Linux x64 | `wolfden-linux-x64` |
| Linux arm64 | `wolfden-linux-arm64` |
| Windows x64 | `wolfden-windows-x64.exe` |

```bash
# Linux
sha256sum -c SHA256SUMS --ignore-missing
# macOS
shasum -a 256 -c SHA256SUMS --ignore-missing
chmod +x wolfden-darwin-arm64 && mv wolfden-darwin-arm64 /usr/local/bin/wolfden
```

```powershell
# Windows: comparar a mano con la línea de SHA256SUMS
(Get-FileHash .\wolfden-windows-x64.exe -Algorithm SHA256).Hash
```

- **macOS:** el binario no está firmado. Si Gatekeeper lo bloquea, quitá la cuarentena después de verificar el hash: `xattr -d com.apple.quarantine wolfden`.
- **Windows:** SmartScreen puede avisar por ser un binario sin firmar. Es esperable; lo que cuenta es que el hash coincida.

`wolfden --version` imprime la versión. Si el server pide una más nueva, los comandos salen con código 5 y te dicen cuál.

## Vincular una laptop

```bash
wolfden login --server https://tu-vault
```

1. El CLI muestra un **código de 8 caracteres** y la **huella de la clave de esta máquina**.
2. En la web, `/vault/security` > Máquinas > Vincular máquina: escribí el código, comparé la huella con la de la terminal y aprobá (te pide una prueba fresca: passkey o master). Elegís el plazo (30, 90 o 365 días) y los grupos con sus items.
3. El CLI muestra la **huella de la clave de tu cuenta**: compará con la de `/vault/security`. Si no coincide, revocá la máquina.

`wolfden whoami` muestra servidor, máquina, dueño, vencimiento y ambas huellas. Si la clave de tu cuenta cambia, la máquina deja de abrir secrets y hay que volver a vincular. `wolfden logout` borra la credencial de este equipo.

### Dónde queda la credencial

En el **llavero del sistema**: Llavero de macOS, Credential Manager de Windows y Secret Service (libsecret) en Linux. Nunca en un archivo.

Si no hay llavero (por ejemplo, Linux sin Secret Service), `login` te muestra la credencial una sola vez y la tenés que pasar por la variable `WOLFDEN_CREDENTIAL`:

```bash
export WOLFDEN_CREDENTIAL='wfd_cred_...'
```

`WOLFDEN_SERVER` fija el servidor; sin ella se usa el del último login.

## Referencias: `.env.wolfden`

Un archivo en formato `.env` que **va commiteado**: los valores son referencias, no secrets.

```dotenv
DATABASE_URL=wolfden://Producción/Base de datos
STRIPE_KEY=wolfden://Producción/Stripe
DB_USER=wolfden://Producción/Base de datos#username
LEGACY=wolfden://a1b2c3d4e5f6
```

- `wolfden://<Grupo>/<Título>`: se separa en la primera `/`; si el grupo tiene una `/`, escribila como `%2F`. La comparación es exacta.
- `wolfden://<uid>`: el uid del item.
- `#username`: el usuario del item en lugar del secret. Sólo ese sufijo exacto es un campo: cualquier otro `#` es parte del título (`wolfden://Infra/Issue #42`, `wolfden://Prod/Token C#`). Un título que termina en `#username` se referencia por uid.
- Si dos items coinciden con `Grupo/Título`, es error y el mensaje lista los uids: usá uno.
- Sólo se resuelven items que la máquina ve; no existe lo que no se compartió con ella.
- Si la máquina ve más secrets de los que entran en la lista (`wolfden ls` avisa que está truncada), una referencia por `Grupo/Título` podría ser ambigua sin que el CLI lo sepa: falla con código 4 y hay que usar el uid.

**Repos que ignoran `.env*`:** si tu `.gitignore` tiene `.env*`, el archivo no se commitea. Agregá una excepción:

```gitignore
.env*
!.env.wolfden
```

## Comandos

```bash
wolfden ls [--json]                       # secrets que esta máquina ve (sin valores)
wolfden read wolfden://Grupo/Título [--reveal]
wolfden env [--file f] [--reveal] > .env.local
wolfden run [--file f] [--no-mask] -- <comando> [args...]
```

### `--reveal` y la terminal

`read` y `env` **se niegan a imprimir un secret en una terminal** salvo con `--reveal` (salen con código 2 sin tocar la red). Redirigir la salida alcanza: `wolfden env > .env.local`. Si el valor trae caracteres de control o de dirección de texto, tampoco se imprime en una terminal aunque uses `--reveal`: redirigí a un archivo o pipe.

### `wolfden env`

Escribe un dotenv con los valores resueltos, pensado para que `@next/env` y bash lo lean **literalmente**, sin expandir `$`. Si un valor no se puede escribir sin alterarlo (por ejemplo, con un retorno de carro), no lo emite: sale con código 4 y te manda a `wolfden run`.

### `wolfden run`

Resuelve y descifra **todo antes de lanzar** el comando: si una referencia falla, no se ejecuta nada (código 4). Después inyecta los valores en el entorno del hijo y **enmascara** como `***` lo que aparezca en su stdout y stderr. El CLI quita del entorno del hijo su propia credencial (`WOLFDEN_CREDENTIAL`, `WOLFDEN_KEY` y cualquier variable con valor `wfd_*`).

El enmascarado es **best-effort**: un programa que transforma el valor (lo hashea, lo corta, lo recodifica) lo escapa. `--no-mask` lo desactiva. Lo que viene después de `--` es del hijo: el CLI no interpreta sus flags.

## Códigos de salida

| Código | Significado |
| --- | --- |
| 0 | OK |
| 1 | Error general (red, servidor, vínculo rechazado o vencido) |
| 2 | Uso incorrecto, archivo de referencias inválido, o se negó a imprimir en una terminal |
| 3 | Credencial inválida, vencida, revocada o rechazada (incluye el OIDC de CI) |
| 4 | Referencia inexistente, ambigua o item no entregable (con confirmación, sin llave todavía, valor imposible de escribir en un `.env`) |
| 5 | El CLI es demasiado viejo para este servidor |

## GitHub Actions

Para que un workflow lea secrets:

```bash
wolfden login --github --server https://tu-vault   # desde tu laptop, dentro del repo
```

El CLI detecta el repo (o pasá `--repo owner/repo`, o `--repo-id` y `--owner-id` si no hay `gh`), muestra el código y la huella, y en la web aprobás eligiendo **las ramas exactas** (`main`, sin comodines) y los grupos. El resultado es el secret `WOLFDEN_KEY`: con `gh` instalado se carga solo en el repo (el valor viaja por stdin); sin `gh`, el CLI lo imprime una vez y lo cargás a mano en *Settings > Secrets and variables > Actions*.

La máquina queda atada al **ID numérico** del repo y de su dueño, no a su nombre, y a esas ramas. En el job, el CLI cambia el token OIDC de GitHub por uno corto: no hay credencial de larga vida en el repo.

### Qué eventos pueden leer secrets

Sólo `push`, `workflow_dispatch` y `schedule`. Cualquier otro disparador (`pull_request`, `pull_request_target`, `workflow_run`, `issue_comment`, `release`...) se rechaza con `OIDC_CLAIMS_MISMATCH` y queda en el historial de la máquina. La razón: esos eventos pueden ejecutar código que no revisaste, con el token de una rama permitida (un PR de un fork, un comentario, un workflow encadenado). Quien puede pushear a una rama aprobada sí lee los secrets habilitados: cuidá la protección de esas ramas.

### Workflow de ejemplo

```yaml
name: deploy
on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha-del-commit>

      - name: Instalar wolfden (hash pineado)
        run: |
          curl -fsSL -o wolfden https://github.com/nazsaciank/wolfden-vault/releases/download/cli-v1.0.0/wolfden-linux-x64
          echo "<sha256 de wolfden-linux-x64, de SHA256SUMS>  wolfden" | sha256sum -c -
          chmod +x wolfden

      - name: Desplegar con secrets
        env:
          WOLFDEN_KEY: ${{ secrets.WOLFDEN_KEY }}
          WOLFDEN_SERVER: https://tu-vault
        run: ./wolfden run -- ./scripts/deploy.sh
```

- `permissions: id-token: write` es obligatorio: sin él el job no puede pedir el token OIDC y el CLI lo dice.
- **El hash va pineado y commiteado** en el workflow: así un release alterado no se ejecuta.
- `WOLFDEN_KEY` y `WOLFDEN_SERVER` van **sólo en el step de `wolfden`**, no a nivel de job ni de workflow, para que el resto de los steps (y las acciones de terceros) no vean la mitad de llave.
- `WOLFDEN_SERVER` es obligatorio en CI. El `audience` del token es el origen del servidor.
- `wolfden run`, `wolfden read` y `wolfden env` registran cada valor entregado con `::add-mask::`, así que el log de Actions también los oculta (por ejemplo, un `TOKEN=$(./wolfden read wolfden://Prod/Token)` seguido de un `curl -v` o un `set -x`). Los comandos de máscara van **por stderr**, nunca por stdout: la salida del comando (`./wolfden run -- terraform output -json > tf.json`) queda intacta y sin secrets en claro. El runner de Actions procesa los comandos de workflow en stdout y en stderr; `bun run cli:check-runners` lo verifica en los tres runners (registra un canario con el mismo helper del CLI y falla si sale en claro en el log). La credencial (`WOLFDEN_KEY`) no se registra: GitHub ya la enmascara como secret del repo.
- Riesgo aceptado: el hijo de `run` conserva las variables `ACTIONS_ID_TOKEN_REQUEST_*` que GitHub pone en todo el job (sacarlas rompería usos legítimos como OIDC con AWS). Un programa lanzado por `wolfden run` podría pedir su propio token, pero es el mismo workflow, rama y evento que aprobaste.

## Vencimiento y revocación

La credencial vence siempre (30, 90 o 365 días) y te avisamos una semana antes por mail y notificación. Renovar y revocar se hace en `/vault/security` > Máquinas. Revocar corta el acceso en el próximo pedido y te muestra lo que la máquina leyó para que cambies esos valores en cada sitio: la rotación de la llave del item no cambia el valor.

## Qué no hace

- No escribe ni crea secrets.
- No entrega items con confirmación al revelar.
- No guarda secrets en disco por su cuenta: `env` escribe sólo donde le pedís.
- No reemplaza cambiar un valor ya leído si revocás una máquina.
