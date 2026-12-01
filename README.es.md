# claude-cleaner-hook

[Read in English](README.md)

Un hook de [Claude Code](https://claude.com/claude-code) que limpia lo que dejan tus agentes.

Las sesiones de agentes en paralelo dejan restos: un worktree por tarea, una rama por PR, servidores de
desarrollo que siguen corriendo desde carpetas que ya no existen y cachés que no paran de crecer. Cuando un
`git push` o un `gh pr merge` termina bien, este hook lanza en segundo plano una limpieza de todo lo que ya
no guarda trabajo:

- **worktrees ya fusionados**, también los que están fuera de la carpeta del repo y los de PRs fusionados por
  squash;
- **ramas locales ya fusionadas**;
- **procesos huérfanos**: servidores de desarrollo y ejecuciones de tests que siguen vivos desde un worktree
  borrado;
- **ficheros viejos de caché**, en las carpetas que elijas;
- **restos de Docker**, si lo activas.

Es Node puro, sin dependencias. Funciona en Windows, macOS y Linux, y necesita Node 18+ y git 2.38+. No usa
`gh` ni ninguna API web. La única llamada de red es un `git fetch`.

## Instalación

Clónalo en la carpeta de hooks de Claude Code:

```sh
git clone https://github.com/pedrovelasquez9/claude-cleaner-hook ~/.claude/hooks/claude-cleaner-hook
```

Después regístralo en `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/claude-cleaner-hook/index.mjs" }]
      }
    ]
  }
}
```

Antes de confiar en él, puedes ver qué borraría en un repo:

```sh
node ~/.claude/hooks/claude-cleaner-hook/index.mjs --run /ruta/al/repo --dry-run
```

Para actualizarlo, ejecuta `git pull` en esa carpeta.

## Cuándo se ejecuta

- **Disparo:** una llamada de Bash o PowerShell cuyo comando contiene `git push` o `gh pr merge`, más los
  patrones que agregues en `extraTriggers`. No lo disparan:
  - `git push --dry-run`;
  - el texto dentro de un heredoc o de un here-string de PowerShell, como un mensaje de commit que menciona
    «git push».
- **En segundo plano:** la limpieza corre desacoplada, así que la sesión nunca la espera. El hook le añade al
  agente una línea con la ruta del log, `<tmpdir>/claude-cleaner-hook.log`.
- **Límites:** como mucho una vez cada `throttleMinutes` (20 por defecto) y nunca dos ejecuciones a la vez.
- **A mano:** `node index.mjs --run <repo> [--dry-run] [--force]`. `--force` se salta el límite de frecuencia.

## Qué borra, en orden

1. **Docker** (solo con `"docker": true`):
   - contenedores parados que no son de compose;
   - imágenes sin usar (`image prune -a`);
   - la caché de build.

   Nunca toca los volúmenes. En Windows, si Docker Desktop no responde, prueba con Docker dentro de WSL.
2. **Comandos del repo:** ejecuta tus `commands` y después `git worktree prune`.
3. **Worktrees** que pasan todas las comprobaciones de [Cuándo se conserva un worktree](#cuándo-se-conserva-un-worktree).
4. **Ramas locales** que cumplen las tres condiciones:
   - están contenidas en `origin/<rama por defecto>`;
   - ningún worktree las tiene activas;
   - su reflog no muestra cambios en `idleHours`.
5. **Procesos huérfanos:** cualquier proceso cuya línea de comandos nombra la ruta de un worktree que ya no
   existe. El limpiador recuerda durante 7 días cada ruta de worktree que ha visto, así la reconoce aunque la
   carpeta ya no esté.
6. **Cachés:** ficheros con más de `cacheMaxAgeDays` días en cada carpeta de `cacheDirs`.

Los pasos son independientes: si uno falla, lo deja en el log y sigue con el siguiente.

## Cuándo se conserva un worktree

Un worktree se queda si se cumple **cualquiera** de estas condiciones:

| Se conserva cuando… | Por qué |
|---|---|
| es el checkout principal o el worktree donde se hizo el push | estás trabajando ahí |
| está bloqueado (`git worktree lock`) | alguien pidió conservarlo |
| tuvo actividad de git en las últimas `idleHours` (12 por defecto) | un agente puede estar entre un paso y otro |
| `git status` muestra cambios, incluidos ficheros sin seguimiento | hay trabajo sin commitear |
| su HEAD no está contenido en `origin/<rama por defecto>` | hay trabajo sin fusionar |
| tiene un `.env*` o un `settings.local.json` ignorado | secretos locales |
| un proceso en marcha nombra su ruta en su línea de comandos | algo lo está usando |

Para saber si el trabajo de un worktree ya está contenido, el limpiador ejecuta `git merge-tree --write-tree`.
Si fusionar el worktree en la rama por defecto no cambiaría nada, su trabajo ya está ahí. Por eso cuentan
como fusionados también los merges por squash y por rebase.

Para borrar usa `git worktree remove` sin `--force`. En Windows hay carpetas que no se pueden borrar por las
rutas largas de `node_modules`. El limpiador primero las vacía con `robocopy /MIR` y después las borra.

Nunca toca volúmenes de Docker, contenedores de compose, el checkout principal, ramas remotas ni nada de
`~/.claude`.

## Configuración

La configuración es opcional y va en JSON. Estos ficheros se combinan en este orden, y el último manda:

1. `~/.claude/claude-cleaner-hook.json`, para todos tus repos;
2. la entrada de ese mismo fichero en `repos` para el repo, con la ruta absoluta del repo como clave, para lo que no puedes commitear en él;
3. `<repo>/.claude/claude-cleaner-hook.json`, commiteado en un repo concreto.

| Clave | Por defecto | Qué hace |
|---|---|---|
| `idleHours` | `12` | horas que un worktree o una rama debe estar sin tocarse antes de poder borrarse |
| `throttleMinutes` | `20` | minutos mínimos entre dos ejecuciones |
| `docker` | `false` | activa el paso 1. Viene apagado porque `image prune -a` también borra imágenes que descargaste a propósito |
| `cacheDirs` | `[]` | carpetas, relativas a la raíz del repo, cuyos ficheros viejos se borran |
| `cacheMaxAgeDays` | `7` | días de antigüedad a partir de los cuales se borra un fichero de caché |
| `extraTriggers` | `[]` | expresiones regulares adicionales, escritas como texto, que también disparan la limpieza |
| `skipWorktreeDirs` | `[]` | carpetas de worktrees que no se tocan, por ejemplo las que gestiona otra herramienta |
| `agentNote` | `""` | texto que se añade al aviso que recibe el agente cuando empieza una limpieza, por ejemplo un recordatorio de tu propia rutina de limpieza |
| `commands` | `[]` | comandos que se ejecutan en la raíz del repo, como `{ "run": [...], "dryRun": [...] }`. En una simulación se usa `dryRun` |

Un ejemplo de fichero de usuario. La entrada de `repos` es para un monorepo con pnpm y turbo que fusiona con su propio script:

```json
{
  "repos": {
    "/home/yo/code/monorepo": {
      "docker": true,
      "cacheDirs": [".turbo/cache", ".playwright-mcp"],
      "extraTriggers": ["\\bmerge-train\\b.*--ready"],
      "skipWorktreeDirs": [".claude/worktrees"],
      "commands": [
        { "run": ["pnpm", "worktrees:prune", "--apply"], "dryRun": ["pnpm", "worktrees:prune"] }
      ]
    }
  }
}
```

La variable de entorno `CLAUDE_CLEANER_STATE_DIR` cambia dónde se guardan los ficheros de estado (la marca de
la última ejecución, el bloqueo, el log y la lista de rutas de worktrees conocidas). Por defecto van en la
carpeta temporal del sistema.

## Estructura

```
index.mjs           punto de entrada: lee los argumentos y ejecuta los pasos en orden
src/session.mjs     la parte de Claude Code: entrada del hook, disparo y lanzamiento en segundo plano
src/config.mjs      valores por defecto y los dos ficheros de configuración
src/state.mjs       marca de ejecución, bloqueo, log y registro de rutas de worktrees
src/git.mjs         consultas de git de solo lectura (rama por defecto, contención, worktrees, actividad)
src/docker.mjs      paso 1
src/commands.mjs    paso 2
src/worktrees.mjs   paso 3
src/branches.mjs    paso 4
src/processes.mjs   listado de procesos y paso 5
src/caches.mjs      paso 6
src/platform.mjs    utilidades del sistema: comandos con log, comparación de rutas, borrado de carpetas
```

## Límites

- **Detección de procesos en Windows.** Windows no deja ver la carpeta de trabajo de otro proceso. Un proceso
  solo cuenta como «usando» un worktree si la ruta del worktree aparece en su línea de comandos. Un proceso
  lanzado desde dentro de la carpeta con rutas relativas no se detecta. Las demás comprobaciones (actividad
  reciente, cambios sin commitear, trabajo sin fusionar) siguen protegiendo ese worktree.
- **La rama base sale de `origin`.** Es `origin/HEAD`, luego `origin/main` y luego `origin/master`. Si no
  existe ninguna, se saltan los pasos de worktrees y ramas.
- **El disparo compara texto.** Un texto entre comillas que menciona `git push`, como `git commit -m "git push"`,
  también lanza una ejecución. Esa ejecución respeta el límite de frecuencia y solo borra lo mismo que
  borraría tras un push de verdad.

## Pruebas

```sh
npm test
```

La prueba crea un repo desechable con worktrees en todos los estados:
- fusionado por squash;
- sin fusionar;
- con cambios sin commitear;
- con un `.env`;
- bloqueado.

Comprueba qué conserva el limpiador, qué borra y qué comandos lo disparan.

## Licencia

[MIT](LICENSE)
