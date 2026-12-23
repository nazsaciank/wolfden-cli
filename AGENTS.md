# Guía para quien extienda este repo

Este repo tiene el CLI (`wolfden`) y la cripto zero-knowledge de Wolfden Vault. Las convenciones de abajo son **obligatorias**: cualquier persona o IA que escriba código acá tiene que replicarlas en vez de inventar patrones nuevos. La idea es que todo el código se lea como si lo hubiera escrito la misma mano.

## Estructura

```
packages/core/   @wolfden-vault/core: cripto y contrato de la API de máquinas (isomórfico)
packages/cli/    @wolfden-vault/cli: el binario `wolfden` y las piezas reutilizables
setup/           action de GitHub que instala el binario verificando su hash
scripts/         tooling del repo (barrido público, release, smoke del paquete)
```

Gestor y runtime: **Bun** (`bun install --frozen-lockfile`). Versiones exactas en `package.json`.

## Estilo

- Tabs de ancho 4, Prettier con `printWidth: 180`, punto y coma, comillas dobles.
- Archivos y carpetas en **kebab-case** (`open-copy.ts`, `env-file.ts`). Identificadores en camelCase; constantes de módulo en SCREAMING_SNAKE_CASE; tipos y clases en PascalCase.
- **Named exports**, nunca `export default`. Sin barrels, salvo `packages/cli/src/testing/index.ts`.
- TypeScript `strict`. Sin `any` sin justificación: preferí `unknown` y type guards.
- Imports relativos con extensión `.ts` dentro de un paquete; entre paquetes, el nombre publicado (`@wolfden-vault/core/...`).
- Comentarios mínimos: sólo el porqué cuando no es obvio. JSDoc en español y sólo si aporta algo que el nombre y el tipo no dicen.
- Textos para la persona que usa el CLI en español rioplatense, sin emojis.

## Errores

- En `core`: `CoreError` con `code` (cadena estable) y `status`. Sin i18n y sin texto pensado para mostrar.
- En el CLI: `CliError` con su código de salida (`EXIT`). Sólo `main.ts` lo traduce a `process.exitCode`.
- Nunca `Error` crudo para un caso de negocio.
- **Los mensajes de los schemas Zod de `core` son ids estables**, no texto para mostrar: cada consumidor los traduce a su manera. El CLI los ignora y arma su propio mensaje.

## `core` es isomórfico

`packages/core` corre igual en el navegador, en un Worker y en Bun. Por eso:

- Nada de `node:*`, de `Bun`, de `process.env` ni de acceso a disco o red.
- `hash-wasm` se importa **sólo** en `crypto/argon2.ts` y es peer opcional: quien no usa `crypto/argon2` ni `crypto/kdf` no lo necesita.
- La codificación de `protocol/run-approval` es canónica y versionada: cambiarla rompe la compatibilidad con navegadores y CLIs publicados, así que exige subir la versión de la etiqueta.
- Todo ciphertext lleva AAD que lo ata a su contexto (ids de item, versión, época, destinatario). Los ids no admiten `/` ni `.`.
- **Sellado:** `@wolfden-vault/core/seal` es la **única** puerta para sellar una llave de item para otro usuario. Está prohibido importarla desde el CLI: el CLI sólo abre copias, nunca sella. Un test de superficie (`surface.source.test.ts`) lo verifica leyendo el AST.

## Reglas del CLI

- **Llavero único:** `Bun.secrets` sólo se toca en `packages/cli/src/keychain.ts`. Sin llavero no hay respaldo en archivo: la credencial llega por `WOLFDEN_CREDENTIAL`.
- **Entorno único:** `process.env` sólo se lee en `packages/cli/src/env.ts`.
- **Texto del server en la terminal:** todo lo que manda el server y se imprime (nombres, códigos, versión mínima, vencimientos) pasa por `sanitizeTerminalText`. `ApiError` descarta el `message` del server.
- **El valor de un secret jamás se sanitiza ni se altera.** Si trae caracteres de control, de dirección de texto o C1, `read` y `env --reveal` se niegan a imprimir en una terminal.
- `read` y `env` se niegan a escribir en una terminal sin `--reveal` (salida 2, sin tocar la red).
- `env` escribe un dotenv que `@next/env` y bash leen literalmente, sin expandir `$`. Un valor que no se puede escribir sin alterarlo no se emite (salida 4).
- `run` resuelve y descifra todo antes de lanzar el hijo, enmascara su stdout y stderr, emite `::add-mask::` por stderr en Actions y saca del entorno del hijo la credencial del propio CLI (`WOLFDEN_KEY`, `WOLFDEN_CREDENTIAL` y toda variable cuyo valor empiece con `wfd_`). No interpreta flags después de `--`.
- **Login por navegador:** el servidor local del callback escucha sólo en `127.0.0.1` y exige el `Host` exacto. El `state` es de un solo uso y se compara en tiempo constante. El fragmento de la URL no lleva `&`, `=` ni `?` en sus valores. El navegador se abre por argv, sin shell. La terminal confirma recién después de guardar la credencial. Con SSH, Linux sin escritorio, Actions o `--no-browser` se usa el código impreso.
- **Corridas de escritura (`rotate`, `set`):** el CLI nunca sella. `runs/open-material.ts` (`openRunMaterial`) es el único camino que abre material de una corrida: valida al aprobador contra la clave de dueño fijada, exige que la copia del item la haya sellado el dueño para esa corrida (nunca la copia habitual de la máquina) y limpia las llaves en `finally`. Las copias `via: "run"` se abren sólo con `openRunItemKey` y el digest de aprobación que recalcula `openRunMaterial` con lo que pidió la terminal y lo que recibió (nunca con un digest que mande el server): si algo difiere de lo aprobado, no abre nada y sale con el código de credencial antes de guardar la pendiente o llamar al proveedor. `openSealedItemKey`, `openRunItemKey`, `decryptSecret` y `encryptSecret` sólo se llaman en `core/open-copy.ts` y `runs/open-material.ts`. El link de aprobación lleva el uid del item (`/run#<corrida>.<llave>.<item>`).
- **La pendiente va antes que el proveedor:** el valor nuevo se guarda cifrado (`runPending`) antes de reportar el inicio de la aplicación y de llamar al proveedor. Con una pendiente ya guardada se reaplica esa, nunca se genera otra.
- **Ningún valor en la salida:** ni la terminal, ni `--json`, ni los reportes al server, ni los logs ni las excepciones llevan un valor. Del proveedor sólo se informa un código corto. El valor de `set` entra sólo por stdin.
- **Red saneada:** los pedidos a proveedores pasan sólo por `providerRequest` y los de señales sólo después de `assertSafeSignalUrl` (se revalida en cada intento). Siempre `redirect: "manual"`. Un test de superficie lo verifica sobre el AST.
- **Receta débil:** el CLI se niega a aplicarla en un proveedor salvo con `--allow-weak` en `rotate`.
- Códigos de salida (`EXIT`): 0 ok, 1 error, 2 uso, 3 credencial, 4 referencia o item no entregable, 5 CLI desactualizado, 6 corrida pendiente de aplicar, 7 señales pendientes.

## Versionado

Una sola versión para `core`, `cli` y los binarios (todos salen del mismo tag `vX.Y.Z`). Semver con este criterio:

- **Mayor** sólo si algo ya guardado deja de abrirse, o un CLI ya vinculado deja de andar sin volver a vincular. Ejemplos: cambiar el formato del sobre cifrado o del AAD, cambiar el formato de la credencial.
- **Menor** si el cambio sólo exige actualizar el CLI (por ejemplo, un cambio de protocolo con versión mínima nueva en el server) o suma capacidades.
- **Parche** para arreglos que no tocan contrato.

## Tests

- `bun run test` (compila `core` y corre `bun test`). Los tests viven junto al archivo que prueban, con sufijo `.test.ts`; los helpers de tests, `.test-utils.ts`.
- El subpath `testing` del paquete del CLI publica los falsos para probar corridas (`createFakeProviderFetcher`, `createFakeWebhookFetcher`, `createFakeRunServer`): no son código de producción.
- Los guards de superficie usan el compiler API de TypeScript y cuentan el nodo real del AST, no un comentario ni un string.
- `bun run smoke:pack` empaqueta los paquetes y verifica que se instalan y corren desde el tarball.
- `bun run typecheck` cubre los paquetes (build) **y** los tests y scripts (`tsconfig.check.json`, con los tipos oficiales de Bun).
- `bun run check:public --history` barre árbol, historia y mensajes de commit buscando referencias internas y exige que existan los documentos públicos. Tiene que dar 0 antes de cada commit.
- Lo que la historia ya publicada tiene y no se puede reescribir se acepta uno por uno en `scripts/check-public-history.json` (commit completo, ruta y patrón). Nunca se suma una entrada para un commit nuevo: se corrige el commit antes de pushear.

## Commits y releases

- Mensajes de commit en castellano, convencionales (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`), sin ids de decisiones, de planes ni de fases, y sin rutas de planificación privada.
- Los releases salen por **tag** (`vX.Y.Z`) y los publica el workflow. Nadie publica a mano ni sube binarios a mano.
- Después de cada release se mergea un commit "setup: hashes de vX.Y.Z" con los hashes que la action `setup/` verifica; ése es el SHA que se fija al usarla (ver el README).

## Seguridad

Las vulnerabilidades se reportan por canal privado, no por issues públicos (ver `SECURITY.md`). Nada de material de llaves en logs, excepciones ni mensajes: ni `authKey`, ni envolturas, ni llaves, ni códigos, ni secrets.
