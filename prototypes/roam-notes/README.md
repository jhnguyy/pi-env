# Notes fixture

This opt-in Pi Roam test exposes one Code Mode verb, `fixture__notes__tools__read`. It reads `wiki/example.md` from memory through the existing Notes contract. It does not open a vault, register anything in the daily CLI, or expose Notes mutations.

## Reproduce the nightly harness test (Linux x64)

1. Use a disposable directory for `ROAM`, not a live installation. The tested [nightly manifest](https://dl.earendil.com/pi-roam/nightly/manifest.json) was build `202612180409`, revision `7543eba8a79d913a0ae65c34dfcd65c143a95b47`. The manifest moves; use the two matching archives from its `files/` directory, not just a package with version `1.10.0`. From the directory containing those archives:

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

2. From the root of an [initialized worktree](../../CONTRIBUTING.md#prepare-a-checkout), stage the fixture under that runtime. Bundle the worktree's built Notes contract; leave Roam's public APIs for the host to supply. No daemon piece or plugin install is needed.

   ```sh
   (
     set -eu
     stage=$(mktemp -d "$ROAM/fixture.XXXXXX")
     cp -R prototypes/roam-notes/. "$stage/"
     "$ROAM/node/bin/esbuild" prototypes/roam-notes/worker.ts --bundle --platform=node --format=esm \
       '--external:@earendil-works/p4/*' --external:./plugin.ts \
       --alias:@pi-env/notes/contract=./src/extensions/notes/dist/contract.js --outfile="$stage/worker.ts"
     home=$(mktemp -d)
     mkdir -m 700 "$home/tmp" "$home/run"
     cd "$stage"
     env -i HOME="$home" TMPDIR="$home/tmp" XDG_RUNTIME_DIR="$home/run" PATH="$ROAM/node/bin:/usr/bin:/bin" \
       GOMAXPROCS=2 timeout 60 node --import @earendil-works/p4/v1/testing/register --test test/read.test.mjs
   )
   ```

Expect one passing test: the faux model gets the canonical path, revision and text for `@wiki/example.md`; the harness rejects `action: "delete"` as an unknown field. This exercises the staged worker, not stable Roam or an installable plugin package.
