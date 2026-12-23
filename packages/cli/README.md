# wolfden (CLI)

`wolfden` lee secrets de tu vault desde una laptop o desde GitHub Actions, sin que el servidor vea nunca un secret en claro. La máquina tiene su propia identidad: el server le entrega el texto cifrado y una copia de la llave sellada para ella, y el descifrado pasa en tu equipo.

Lee secrets y, con tu aprobación en la web, también los **rota** (`rotate`) o **guarda un valor nuevo** (`set`); ver [Rotar y escribir valores](#rotar-y-escribir-valores). No crea ni borra items. Los items con confirmación al revelar (`confirmOnReveal`) no se entregan a máquinas.

## Instalación

Con Bun:

```bash
bun add -g @wolfden-vault/cli
# o sin instalar:
bunx @wolfden-vault/cli --version
```

Sin Bun (y en Windows) hay binarios en [GitHub Releases](https://github.com/nazsaciank/wolfden-cli/releases) con un archivo `SHA256SUMS` y atestación de procedencia. La verificación paso a paso está en el [README del repo](../../README.md#verificar-un-binario).

`wolfden --version` imprime la versión. Si el server pide una más nueva, los comandos salen con código 5 y te dicen cuál.

- **macOS:** el binario no está firmado. Si Gatekeeper lo bloquea, quitá la cuarentena después de verificar el hash: `xattr -d com.apple.quarantine wolfden`.
- **Windows:** SmartScreen puede avisar por ser un binario sin firmar. Es esperable; lo que cuenta es que el hash coincida.

## Vincular una laptop

```bash
wolfden login --server https://tu-vault
```

`wolfden login` abre el navegador en la página de autorización de tu vault y, al aprobar ahí, verifica solo la clave de tu cuenta: no hay que comparar nada a mano. La terminal siempre imprime el link y el **código de 8 caracteres**, por si el navegador no abre o querés aprobar desde otro equipo.

1. El CLI muestra el código, el link y la **huella de la clave de esta máquina**.
2. En la web (se abre sola, o `/vault/security` > Máquinas > Vincular máquina), comprobá la huella y aprobá (te pide una prueba fresca: passkey o master). Elegís el plazo (30, 90 o 365 días) y los grupos con sus items.
3. Al terminar, la terminal confirma el vínculo y muestra la huella de la clave de tu cuenta. Si el navegador no se usó, compará esa huella con la de `/vault/security`; si no coincide, revocá la máquina.

Si la confirmación no llega al servidor (sin red, error del servidor o límite de pedidos), el CLI la reintenta durante unos 5 minutos. Si igual no hay respuesta, la credencial nueva queda guardada y te pide revisar `/vault/security` > Máquinas: la máquina pudo quedar vinculada y la anterior, revocada. La credencial nueva sólo se borra, y la anterior sólo vuelve, cuando el servidor contesta que la máquina nueva no quedó activa.

**Cuándo no abre el navegador:** en una sesión SSH, en Linux sin escritorio, en GitHub Actions o con `--no-browser`. En esos casos se usa el código y el link impresos (la detección es automática). Si esta máquina ya estaba vinculada, `login` te ofrece reemplazar el vínculo.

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
wolfden rotate [--dry-run] [--restore n] [--skip-signals] [--allow-weak] [--no-browser] [--] <item>
wolfden set [--no-browser] [--] <item>    # el valor entra por stdin
wolfden runs [item] [--json]              # corridas y sus pasos
```

### `--reveal` y la terminal

`read` y `env` **se niegan a imprimir un secret en una terminal** salvo con `--reveal` (salen con código 2 sin tocar la red). Redirigir la salida alcanza: `wolfden env > .env.local`. Si el valor trae caracteres de control o de dirección de texto, tampoco se imprime en una terminal aunque uses `--reveal`: redirigí a un archivo o pipe.

### `wolfden env`

Escribe un dotenv con los valores resueltos, pensado para que `@next/env` y bash lo lean **literalmente**, sin expandir `$`. Si un valor no se puede escribir sin alterarlo (por ejemplo, con un retorno de carro), no lo emite: sale con código 4 y te manda a `wolfden run`.

### `wolfden run`

Resuelve y descifra **todo antes de lanzar** el comando: si una referencia falla, no se ejecuta nada (código 4). Después inyecta los valores en el entorno del hijo y **enmascara** como `***` lo que aparezca en su stdout y stderr. El CLI quita del entorno del hijo su propia credencial (`WOLFDEN_CREDENTIAL`, `WOLFDEN_KEY` y cualquier variable con valor `wfd_*`).

Dentro de GitHub Actions, el CLI registra las máscaras del runner (`::add-mask::`) por stderr, así que si redirigís el stderr de `run` a un archivo no se emiten (el runner no las vería y el valor quedaría sólo en tu archivo): el enmascarado propio de stdout y stderr sigue activo. Redirigí a un archivo sólo si es lo que querés.

El código de salida es el del hijo; los errores propios del CLI empiezan con `wolfden:`.

El enmascarado es **best-effort**: un programa que transforma el valor (lo hashea, lo corta, lo recodifica) lo escapa. `--no-mask` lo desactiva. Lo que viene después de `--` es del hijo: el CLI no interpreta sus flags.

## Rotar y escribir valores

`rotate` y `set` escriben un valor nuevo en un item. La máquina no tiene permiso de escritura permanente: cada corrida necesita **tu aprobación en la web**, y sólo la da el dueño del vault.

```bash
wolfden rotate wolfden://Producción/Base de datos --dry-run   # ensayo: no cambia nada
wolfden rotate wolfden://Producción/Base de datos             # rota la password en el proveedor
wolfden rotate <item> --restore 3                             # vuelve a poner la versión 3 como valor vigente
cat archivo | wolfden set <item>                              # guarda el valor leído de stdin
wolfden set <item>                                            # en una terminal pide el valor oculto, dos veces
wolfden runs                                                  # corridas, estado y pasos (--json para scripts)
```

`<item>` es el uid o una referencia `wolfden://Grupo/Título`, y siempre es un solo item por corrida. Un uid puede empezar con `-`: en ese caso pasalo después de `--` (`wolfden rotate --dry-run -- <uid>`) para que no se lea como una opción. Los comandos que copia la web ya lo traen así.

| Flag | Qué hace |
| --- | --- |
| `--dry-run` | (`rotate`) Ensaya la conexión con el proveedor sin cambiar nada. No se combina con `--restore`. |
| `--restore n` | (`rotate`) Restaura la versión `n` del item (entero, 1 o más). |
| `--skip-signals` | (`rotate`) Aplica la rotación pero no dispara los avisos configurados; quedan salteados. |
| `--allow-weak` | (`rotate`) Es la **única** forma de aplicar en un proveedor una receta que el vault marca como débil. Sin el flag, el CLI se niega antes de generar o guardar nada. |
| `--no-browser` | No abre el navegador; imprime el link de aprobación. |

El valor de `set` **entra sólo por stdin**: nunca por argumento, porque quedaría en el historial del shell y en la lista de procesos. Un valor vacío o de más de 10.000 caracteres se rechaza.

### Cómo se aprueba

1. El CLI crea la corrida, genera una llave efímera sólo para ella y te muestra el link (o abre el navegador). El link lleva el uid del item que pediste (`/run#<corrida>.<llave>.<item>`) y la página rechaza sola un pedido de otro item.
2. En la web ves máquina y red de origen, item, proveedor, receta y los destinos de los avisos, comprobás la **huella de la llave de la corrida** y aprobás con una prueba fresca.
3. Al aprobar, tu navegador sella para esa llave de corrida lo que hace falta abrir. El CLI exige que la **llave del item la haya sellado el dueño para esta corrida**: la copia habitual de la máquina no se acepta para escribir, así un servidor no puede saltear tu aprobación. También comprueba que quien aprobó es la clave de dueño fijada al vincular; si no, no abre nada y sale con código 3.
   Lo que aprobás queda atado a esas copias: proveedor, parámetros, item de admin, señales, receta, tipo de corrida, ensayo y versión base. El CLI recalcula esa huella con lo que pidió en la terminal y lo que entregó el servidor; si el servidor entrega otra cosa, el CLI no puede abrir el material y sale con código 3, sin guardar nada ni llamar al proveedor.
4. Con el material abierto, el CLI guarda cifrado el valor nuevo como pendiente **antes** de tocar al proveedor, lo aplica, lo promueve a valor vigente y dispara los avisos.

**Retomar:** si algo se corta, repetí el mismo comando. El CLI avisa que hay una rotación a medias y sigue desde el paso donde quedó, sin generar otro valor: reaplica el que ya estaba guardado (sólo si corresponde a la versión siguiente del item). Los códigos de salida 6 y 7 son justamente esos dos casos.

**Aviso:** rotar cambia la password **del mismo usuario** de la base. Las conexiones abiertas con la password vieja pueden cortarse y las aplicaciones que la tengan cargada fallan hasta que se redesplieguen con la nueva.

### Qué nunca se imprime

Ni la terminal, ni `--json`, ni el resumen, ni los logs llevan un valor: el CLI informa pasos, versiones y códigos cortos. Todo texto que viene del servidor se sanea antes de imprimirse (sin caracteres de control ni de dirección de texto). El cuerpo de las respuestas del proveedor se descarta y sólo se informa un código.

### Avisos (señales)

Una rotación puede avisar a otros sistemas: un **deploy hook** (POST vacío) y un **webhook** firmado. Los dispara el CLI desde tu máquina, no el servidor. Las URLs pasan por un guard antes de cada intento: sólo `https` en el puerto 443, sin credenciales en la URL, y se bloquean `localhost`, nombres `.local` e `.internal`, IP literales y direcciones que resuelvan a redes privadas, de loopback, link-local o reservadas (IPv4 e IPv6). Las redirecciones nunca se siguen. El guard se vuelve a correr en cada reintento.

El webhook lleva sólo `item.rotated`, el uid del item, la revisión y la hora: nunca el valor ni el título. Cómo verificar la firma del lado del receptor: [README de core](../core/README.md#verificar-el-webhook).

**Riesgo residual: DNS rebinding.** El guard resuelve el host y bloquea direcciones internas antes del pedido, pero no puede fijar la dirección dentro de un mismo intento: si un DNS controlado por un tercero cambia su respuesta entre el chequeo y la conexión, el pedido podría llegar a una dirección interna. El pedido **nunca lleva el valor** (sólo el aviso y la firma), así que el impacto se limita a un POST sin secretos. Para cerrarlo del todo, usá una URL de señal con IP fija bajo tu control o un receptor que verifique la firma.

### Permisos mínimos del proveedor

La credencial de admin es otro item del vault que la corrida abre sólo cuando hace falta. Dale el mínimo:

- **MongoDB Atlas:** una cuenta de servicio (client id y secret) a nivel de **proyecto** con el rol *Project Database Access Admin*, que edita usuarios de base y nada más. Para `--dry-run` alcanza con *Project Read Only*. El item de admin lleva el client id como usuario y el client secret como valor.
- **Supabase:** un token personal **con alcance a un solo proyecto** y al permiso *Database config* de lectura y escritura (actualizar la password de la base). Sin acceso a la organización.

**Prueba manual tras rotar** (sin poner la password en la línea de comandos):

- *Atlas:* abrí `mongosh` con la URL de conexión sin password y dejá que la pida por prompt; confirmá que conecta con la nueva y que la anterior falla por autenticación.
- *Supabase:* guardá `PGPASSWORD=<password>` en un archivo local fuera del repo, cargalo en tu shell sin escribirla en el comando, conectate con `psql` y confirmá que la nueva funciona y la anterior falla.

### Riesgos aceptados

- Lo que una corrida ya entregó a un proveedor o a un receptor no se puede deshacer.

## Códigos de salida

| Código | Significado (los mensajes propios empiezan con `wolfden:`) |
| --- | --- |
| 0 | OK |
| 1 | Error general (red, servidor, vínculo rechazado o vencido) |
| 2 | Uso incorrecto, archivo de referencias inválido, o se negó a imprimir en una terminal |
| 3 | Credencial inválida, vencida, revocada o rechazada (incluye el OIDC de CI) |
| 4 | Referencia inexistente, ambigua o item no entregable (con confirmación, sin llave todavía, valor imposible de escribir en un `.env`) |
| 5 | El CLI es demasiado viejo para este servidor |
| 6 | Corrida pendiente de aplicar: el valor nuevo quedó guardado pero el proveedor no confirmó el cambio. Repetí el mismo comando para retomarla |
| 7 | Señales pendientes: la rotación se aplicó y quedó vigente, pero falló al menos un aviso (deploy hook o webhook). Repetí el comando para reintentarlos |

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

      - name: Instalar wolfden (hash verificado)
        uses: nazsaciank/wolfden-cli/setup@<sha de 40 caracteres>
        with:
          version: 1.1.0

      - name: Desplegar con secrets
        env:
          WOLFDEN_KEY: ${{ secrets.WOLFDEN_KEY }}
          WOLFDEN_SERVER: https://tu-vault
        run: wolfden run -- ./scripts/deploy.sh
```

- `permissions: id-token: write` es obligatorio: sin él el job no puede pedir el token OIDC y el CLI lo dice.
- **La action va pineada por SHA** y verifica el hash del binario: así un release alterado no se ejecuta. Qué SHA fijar y la alternativa manual están en el [README del repo](../../README.md#github-actions).
- `WOLFDEN_KEY` y `WOLFDEN_SERVER` van **sólo en el step de `wolfden`**, no a nivel de job ni de workflow, para que el resto de los steps (y las acciones de terceros) no vean la mitad de llave.
- `WOLFDEN_SERVER` es obligatorio en CI. El `audience` del token es el origen del servidor.
- `wolfden run`, `wolfden read` y `wolfden env` registran cada valor entregado con `::add-mask::`, así que el log de Actions también los oculta (por ejemplo, un `TOKEN=$(./wolfden read wolfden://Prod/Token)` seguido de un `curl -v` o un `set -x`). Los comandos de máscara van **por stderr**, nunca por stdout: la salida del comando (`./wolfden run -- terraform output -json > tf.json`) queda intacta y sin secrets en claro. El runner de Actions procesa los comandos de workflow en stdout y en stderr; el repo lo verifica en los tres runners (ubuntu, windows y macos) (registra un canario con el mismo helper del CLI y falla si sale en claro en el log). La credencial (`WOLFDEN_KEY`) no se registra: GitHub ya la enmascara como secret del repo.
- Riesgo aceptado: el hijo de `run` conserva las variables `ACTIONS_ID_TOKEN_REQUEST_*` que GitHub pone en todo el job (sacarlas rompería usos legítimos como OIDC con AWS). Un programa lanzado por `wolfden run` podría pedir su propio token, pero es el mismo workflow, rama y evento que aprobaste.

## Vencimiento y revocación

La credencial vence siempre (30, 90 o 365 días) y te avisamos una semana antes por mail y notificación. Renovar y revocar se hace en `/vault/security` > Máquinas. Revocar corta el acceso en el próximo pedido y te muestra lo que la máquina leyó para que cambies esos valores en cada sitio: la rotación de la llave del item no cambia el valor.

## Qué no hace

- No escribe sin una aprobación tuya en la web, ni crea ni borra items.
- No entrega items con confirmación al revelar.
- No guarda secrets en disco por su cuenta: `env` escribe sólo donde le pedís.
- No reemplaza cambiar un valor ya leído si revocás una máquina.
