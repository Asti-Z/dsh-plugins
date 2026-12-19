# DSH Plugins

A monorepo of independently installable plugins for **DeepSeek Harness (DSH)**.

> 中文简介：这是 DSH 插件单仓库，每个插件在 `packages/` 下独立成包。目前包含 `dsh-memory-bank`，以后可以继续加入其他插件，不必一个插件建一个仓库。

## Plugins

| Plugin | Version | Description |
| --- | --- | --- |
| [`dsh-memory-bank`](packages/dsh-memory-bank) | 0.1.0 | Persistent per-preset memory, structured vault, diary archive, and session recall. |

## Install

DSH installs plugins from a registry package name or a Git address. Because this repository is a monorepo, the Git address must include a full commit and the package `path:`.

1. Open **Plugins → Add plugin** in DSH.
2. Paste the address for the version you want:

```text
git+https://github.com/Asti-Z/dsh-plugins.git#2e977a5e8ac0e2e4e23b7084ae0b2042cdba4206&path:/packages/dsh-memory-bank
```

3. Install. No npm account is required; DSH fetches the plugin and its runtime dependencies directly.

A full commit makes the address reproducible. The repository root is not a plugin package, so the `path:` is required.

## Discover index

This repository can serve one DSH plugin index for all of its plugins. Add this URL under **Plugins → Discover**:

```text
https://raw.githubusercontent.com/Asti-Z/dsh-plugins/main/plugin-index.json
```

`plugin-index.json` pins every listed version to a commit. It is optional; the direct Git install above works without it.

Discover requires the experimental **Custom plugin indexes** bundle to be enabled (Plugins → Experimental plugins).

## Repository layout

```text
packages/
  dsh-memory-bank/   # each directory is a self-contained DSH plugin bundle
plugin-index.json    # optional DSH market index for all plugins in this repository
```

## Adding a plugin

1. Add a self-contained DSH bundle under `packages/<package-name>/` with its own `package.json`, bundle patch, entry points, README, and license.
2. Keep each plugin's `name`, `version`, dependencies, and `engines.dsh` independent.
3. Treat every package as independently installable from its Git `path:`. Cross-package runtime dependencies need a bundling step or a separately published package.
4. Commit the plugin package, then update the install section above with a full commit that contains it. Update the Plugins table at the same time.
5. Add the plugin and its release commit to `plugin-index.json`, keeping one index for every plugin in this repository.

## License

MIT
