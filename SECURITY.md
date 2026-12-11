# Política de seguridad

## Cómo reportar una vulnerabilidad

Usá el reporte privado de vulnerabilidades de GitHub:

<https://github.com/nazsaciank/wolfden-cli/security/advisories/new>

No abras un issue ni un pull request público con el detalle de una falla. Describí qué viste, cómo reproducirlo y qué impacto tiene; respondemos por el mismo hilo privado.

## Qué está en alcance

- La cripto de `@wolfden-vault/core` (derivación de llaves, sobres, sellado, apertura de copias).
- El CLI `wolfden` (`@wolfden-vault/cli`) y sus binarios: manejo de credenciales, llavero, `env`, `run`, enmascarado, sanitizado del texto del server.
- La action `setup/` y los workflows de este repo (verificación de hashes, procedencia).

El servicio alojado de Wolfden Vault no vive en este repo, pero también se reporta por el mismo canal.

## Versiones soportadas

Sólo la última versión menor publicada recibe correcciones de seguridad.

## Qué esperar

Confirmamos la recepción, evaluamos el impacto y coordinamos con vos la divulgación una vez que haya una versión corregida.
