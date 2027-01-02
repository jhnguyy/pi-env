# pi-env

A [pi](https://github.com/badlogic/pi-mono) package of extensions, skills, and themes, with optional agent guidance. Shared as a reference. Setups are inherently personalized.

## Mission

`pi-env` is a portable agent workbench: reusable tools, skills, workflows, and UI affordances for different environments.

Core design rule:

> Method and storage are separate.

Portable components define reusable practice. Local adapters define storage, credentials, paths, indexes, privacy boundaries, and machine-specific defaults. Reusable skills should discover local policy before reading or writing durable state.

## Setup choices

Nix supplies tools and can package Pi through its upstream flake. Nub installs repository dependencies and runs scripts. Without Nix, Nub supplies the portable runtime path. See [runtime integration](docs/setup.md#runtime-integration).

| Environment                              | Command                                               |
| ---------------------------------------- | ----------------------------------------------------- |
| Fresh machine with local Nix + flakes    | `nix run github:jhnguyy/pi-env#bootstrap -- ~/pi-env` |
| Existing checkout with local Nix         | `nix run .#setup` or `./setup.sh --use-nix`           |
| Externally Nix-managed runtime/container | `./setup.sh --nix-managed`                            |
| No Nix                                   | `./setup.sh --portable`                               |

`--use-nix` means “invoke local Nix now.” Use it only when the machine can realize Nix store paths. `--nix-managed` means “Nix already provided the toolchain/config ownership boundary.” It does not call `nix run`. It uses existing host tools. For externally managed tools with Nub-installed Pi, follow the [external runtime setup contract](docs/setup.md#externally-managed-tools-with-checkout-owned-pi).

Setup uses Pi's package manager to register `pi-env` in your user settings. Ordinary setup keeps your personal choices except for the managed retry and stall-timeout settings. Use `./setup.sh --reset` to restore the baseline. See [setup and reset](docs/setup.md).

Pass `--guidance` to install the [optional prompts and skills](docs/setup.md#system-instructions). Use `pi config` to select individual package resources. Use `/skill:dependency-update` to assess a proposed dependency update.

## Source layout

- [`src/extensions/`](src/extensions/) contains Pi CLI extensions and extension-local code.
- [`src/roam/`](src/roam/) contains Pi Roam plugins and servers.
- [`src/packages/`](src/packages/) contains source modules, including the [Notes reader](src/packages/notes/) shared by both hosts. Modules under `src/packages/pi/` integrate with Pi but are not themselves extensions.
- [`skills/`](skills/) and [`themes/`](themes/) are package resources. [`setup/`](setup/) and [`nix/`](nix/) assemble the workbench; [`scripts/`](scripts/) builds and verifies it.

## Documentation

Repository conventions and area-specific documentation live under `docs/`.

## License

pi-env is available under the [MIT License](LICENSE).
See [third-party notices](THIRD_PARTY_NOTICES.md) for incorporated material.
