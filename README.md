# Terminus Runner

**Cmd-Alt-R** reviews the script under the caret. The margin badge does the same for its own block. The native picker defaults to Cancel. Check the full script, interpreter, environment and working directory before selecting Run. Only complete top-level fences are eligible. The sh and shell labels use `sh`, bash and zsh use their respective shells, and python, python3 and py use `python3`. Each interpreter must be installed locally.

**Cmd-Alt-J** toggles the output panel. Commands entered in the panel run immediately in the project root. Shell code runs with the user's privileges and can modify files. Only execute commands you trust. Hiding the panel leaves the process running. Stop it with the Stop button or **Stop Running Command**.

The default timeout is 30 seconds, configurable from 1 to 300 seconds. Output retains at most 400 entries and 65,536 UTF-16 units. Tests simulate the process API, including cancellation while launching and delayed events from an older run.

Settings can lower the UTF-16 limit or add a UTF-8 byte limit. Zero disables the additional byte limit. The panel strips ANSI controls independently on each stream and keeps the most recent text that fits without splitting a Unicode character. **Output truncated** indicates that earlier output was dropped.

## Restrict commands

To limit both the panel and fenced scripts, enter a JSON object in **Exact commands by interpreter** (`allowedCommands`).

```json
{"sh":["pwd","printf '雪'"],"python3":["print(1)"]}
```

Each entry must match the entire script passed to the interpreter. Use `\n` for line breaks in JSON. Fenced CRLF scripts are normalized to LF. Extra arguments, appended commands and unlisted interpreters are blocked. An empty object or invalid JSON blocks all launches. Leave the setting blank to keep the existing interpreter rules without a command list. **Allowed interpreters** and cell environment restrictions still apply. Review the working directory and environment even for a listed script.

## Review a named cell

Use **Choose a Runnable Cell to Review** to browse the first 1,000 supported cells. **Inspect Cell Without Running** opens a read-only review for the cell under the caret. Run each cell separately when ready.

````markdown
~~~sh {"name":"check","cwd":"tools","env":{"LABEL":"demo"}}
printf '%s\n' "$LABEL"
~~~

```py {name=report env.LABEL="two words"}
import os
print(os.environ["LABEL"])
```
````

The first example needs a `tools` directory under the project root. To enable the sample environment key, add `LABEL` to **Allowed cell environment keys**. The list starts empty. Use comma-separated uppercase names. Reserved keys such as `PATH` are blocked. Values are passed literally. Keep credentials out of notes. Restrict **Allowed interpreters** to any subset of `sh,bash,zsh,python3`. The panel requires `sh`.

The supported Runme-style fields are `name`, project-relative `cwd` and `env`. Absolute paths and parent traversal are rejected. Interactive cells are unsupported. These checks govern the launch configuration. They cannot sandbox a script, prevent symlink escapes or limit the programs a shell can start.

After a cell exits, inspect its output and run **Insert Last Cell Result Below Its Fence**. The `edit` permission allows one insertion containing fenced JSON with the cell, interpreter, UTC exit timestamp, exit code, signal, truncation flag and separate stdout and stderr. A document revision or path change requires a fresh run. No output is saved automatically. Review streams for private values before sharing them.

## Install

In Mardo 1.2.8 or newer, open **Settings → Plugins → Install…** and select this folder.

If your catalog lists Terminus Runner, you can install it from Terminal.

```sh
mardo plugin install mardo.terminus-runner
```

## Tests

Run `node test/critic-torture.test.mjs` or `jsc --watchdog=5000 -m test/critic-torture.test.mjs` here to check command restrictions, stale launches, nested examples and Unicode truncation.

Run `node test/run.mjs` from this folder on macOS. It checks JavaScript syntax and runs the plugin against a strict Mardo v1 host double in Node and Apple JavaScriptCore. Set `JSC` to override the system executable location. Render timings measure the synchronous hook alone.

Run `node test/edge-cases.test.mjs` for boundary cases and a scale benchmark. Both `test/run.mjs` and `test/edge-cases.test.mjs` also run directly with `jsc -m`. Benchmark times are medians of five runs after one warmup.

Run `node test/property.test.mjs` or `jsc -m test/property.test.mjs` for 512 deterministic Markdown and simulated output cases. Failures report the case number and seed.

Run the end-to-end workflow suite from this plugin folder with `node test/workflow-parity.test.mjs` or `jsc --watchdog=5000 -m test/workflow-parity.test.mjs`. From the repository root, prefix the test path with `terminus-runner/`. The suite uses an in-memory project and reports mean render time over 10,000 calls.
