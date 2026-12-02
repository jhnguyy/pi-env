# Container image

The image packages the portable workbench, not a configured agent identity. Credentials, personal settings, sessions, and deployment state remain external. Downstream images own any additional transport tools and their security-update policy.

The [Nix image definitions](../nix/builder-image.nix) supply builder and runtime bases from the same locked tools. The [Dockerfile](../Dockerfile) installs dependencies and hydrates components once in its verification target. Final assembly consumes that output without another installation or build. The non-root runtime omits build-only tooling and receives the same application bundles.

The [image workflow](../.github/workflows/image.yml) owns qualification and retained evidence. It runs `verify:full --prebuilt --defer-workflows` in the builder, checks bundle identity, then runs the workflow suite once in the final runtime. Standalone `verify:full --prebuilt` still runs that suite. Setup fixtures remain part of qualification, not a clean Nub/Nix installer test. Building an image alone does not establish that its tests passed.

Registry publication and new binary-cache exports are blocked while Nix closure notices/corresponding source and OS vulnerability-scan coverage remain unqualified. The closure inventory is not a compliance bundle; a green Trivy result does not establish Nix OS coverage. See [licensing](licensing.md).

For a local Docker build, first load both locked bases, then build the verification target before final assembly:

```bash
for target in builder-image runtime-image; do
  stream="$(nix build ".#$target" --no-link --print-out-paths)"
  "$stream" | docker load
done
docker buildx bake verification
docker run --rm --init pi-env:verification nub run verify:full --prebuilt
docker buildx bake image
```

Downstream images must not assume Debian tools or `apt` are available.
