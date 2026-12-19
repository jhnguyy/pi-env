# Notes

This opt-in prototype adapts the [existing Notes tool](../../src/extensions/notes/README.md) to Roam Code Mode. It does not install a plugin, open a vault, read Pi CLI settings or change default setup. `workbench.notes` deliberately does not reuse the read pilot's identity or inherit grants to its example note.

## Operator configuration

Use this adapter only on a trusted Roam host. The worker reads a bearer from a file for each service request. The bearer can change notes even when Roam gives a session only the reader tools. The separation below controls tool calls; it does **not** sandbox other plugins or shell processes able to read the file. If the worker and its OS identity cannot be trusted with that authority, keep the provider outside the worker instead.

1. Stage the plugin directory as below. For actual use, a Roam operator must separately approve and install the **staged** directory as a folder plugin. The source directory alone is not installable: its worker imports this checkout's Notes sources. No published plugin or stable Roam build is assumed.
2. Set `ROAM_NOTES_URL` to the trusted HTTPS **Notes API root** (e.g. `https://notes.example.invalid/notes`) in the Roam service process environment and `ROAM_NOTES_TOKEN_FILE` to the absolute path of a read-protected bearer file on its worker host. Roam's worker inherits the process environment. Neither setting is a tool argument. Never place the token in the URL, environment, plugin or prompt. The operator must verify that the chosen service version supports guarded mutations; do not point it at a legacy unconditional endpoint.
3. As a person with Admin authority, add a **Notes reader** in the intended place's Settings. Only add a **Notes writer** where mutations are intended; enable only the necessary verbs on its creation form. Neither kind is seeded. Agents cannot create either grant or edit its switches. A place grant applies below it too: do not place it in Global unless every inheriting session should receive it.

`workbench__notes__reader__read` and `__search` cover folder, file, collection and search reads. Calls return `{ text, path?, revision?, nextCursor? }`; pass `nextCursor` to `read` as `cursor` on the same path. `workbench__notes__writer__write`, `__edit`, `__append` and `__delete` use the same arguments as Notes minus `action`. A null revision creates; replace, exact edit and delete require the observed revision. Append reads the target and commits conditionally. Mutations have `replay: "unsafe"`: if confirmation is lost, inspect the note before deciding what to do. Do not automatically retry.

The service must supply `GET files` (inventory), `GET files/<path>` (Markdown, `X-Note-Path`, `X-Note-Rev`), `GET search?q=…`, and guarded `PUT`/`DELETE files/<path>` with a JSON `{ ok: true, path, revision }` receipt. The service must return a single unquoted revision usable as a strong `If-Match` value (no wildcard, weak tag, quote, comma or whitespace). Creation sends `If-None-Match: *`; replacement and deletion quote the observed revision once. The adapter never forwards the bearer across redirects. The service returns a whole inventory; the adapter caps that response at 8 MiB and pages one in-memory snapshot per contract call. Search returns at most the service's own result window. The Notes contract still owns dated items, exact edits, output validation and cursor semantics.

## Stage and check without a provider (Linux x64)

1. Use a disposable directory for `ROAM`, not a live installation. The tested [nightly manifest](https://dl.earendil.com/pi-roam/nightly/manifest.json) was build `202612180409`, revision `7543eba8a79d913a0ae65c34dfcd65c143a95b47`. From the directory containing its matching archives:

   ```sh
   ROAM=$(mktemp -d)
   export ROAM
   (
     set -eu
     sha256sum -c <<'EOF'
   4e001b131e9d3c23d06f4f4745253e7f98f3844d8421e81db281d329aa694d36  pi-roam-202612180409.tar.gz
   2d64a289b0b31583037c2649cc0baf63c1d772e3f183793f846fb6ae4efcf733  node-v26.13.1-esbuild-0.28.2-linux-x64.tar.gz
   EOF
     mkdir "$ROAM/node"
     tar -xzf pi-roam-202612180409.tar.gz -C "$ROAM"
     tar -xzf node-v26.13.1-esbuild-0.28.2-linux-x64.tar.gz -C "$ROAM/node"
     "$ROAM/node/bin/node" --version  # v26.13.1; requires a compatible Linux loader
   )
   ```

2. From the root of an [initialized worktree](../../CONTRIBUTING.md#prepare-a-checkout), stage only the plugin files. The worker bundle embeds Notes and its dependencies; Roam supplies the public SDK at runtime.

   ```sh
   (
     set -eu
     src=prototypes/roam-notes
     stage=$(mktemp -d "$ROAM/notes.XXXXXX")
     cp -R "$src/test" "$src/README.md" "$src/plugin.json" "$src/package.json" "$src/tsconfig.json" "$src/plugin.ts" "$src/server.ts" "$src/web.tsx" "$stage/"
     "$ROAM/node/bin/esbuild" "$src/worker.ts" --bundle --platform=node --format=esm \
       '--external:@earendil-works/p4/*' --external:./plugin.ts --outfile="$stage/worker.ts"
     home=$(mktemp -d)
     mkdir -m 700 "$home/tmp" "$home/run"
     cd "$stage"
     env -i HOME="$home" TMPDIR="$home/tmp" XDG_RUNTIME_DIR="$home/run" PATH="$ROAM/node/bin:/usr/bin:/bin" \
       "$ROAM/bin/pi-roam" plugin check .
     env -i HOME="$home" TMPDIR="$home/tmp" XDG_RUNTIME_DIR="$home/run" PATH="$ROAM/node/bin:/usr/bin:/bin" \
       GOMAXPROCS=2 timeout 60 node --import @earendil-works/p4/v1/testing/register --test test/read.test.mjs
   )
   ```

Expect one passing harness test. With only a reader granted, it rejects an injected action and cannot call delete. After a person grants the writer, the four mutations reach the unconfigured-provider error. It does not prove a successful service call, a live installation, or a service-side authorization policy.
