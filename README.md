<div align="center">
  <img src="Logo/stackarr.svg" width="112" height="112" alt="Stackarr logo" />
  <h1>Stackarr</h1>
  <p><strong>Your homelab, managed from chat.</strong></p>
  <p>
    <a href="https://stackarr.app">Product</a>
    ·
    <a href="https://stackarr.app/docs">Quick start</a>
    ·
    <a href="https://stackarr.app/docs/agent/mcp">Connect an agent</a>
    ·
    <a href="https://stackarr.app/docs/installation">Install</a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/public/screenshots/stackarr-dashboard-dark.png" />
  <img src="apps/docs/public/screenshots/stackarr-dashboard-light.png" alt="Stackarr dashboard showing service health, storage, resources, and configured apps" />
</picture>

Stackarr is a Docker control plane for self-hosted apps. It gives Codex, Claude, Hermes, OpenClaw, LM Studio, and other MCP clients consistent actions for setup, everyday app management, downloads, backups, health checks, and repairs. Media is the first deep integration, not the boundary: start with one app such as Immich or RomM, or let Stackarr coordinate a complete media stack.

The dashboard stays available at the same time, so you can move between chat and manual control whenever you want.

> [!WARNING]
> Stackarr is early-access software. Keep the dashboard bound to `127.0.0.1` until authentication and remote access are configured.

## Install

```bash
mkdir -p stackarr && cd stackarr
curl -fsSL https://stackarr.app/docker-compose.yml -o docker-compose.yml
docker compose --profile stackarr up -d stackarr
```

Open [http://127.0.0.1:7777/setup](http://127.0.0.1:7777/setup).

## Connect an agent

Generate the Codex connection from the running container:

```bash
docker exec stackarr /app/bin/stackarr mcp config codex --profile admin
```

Run the generated command on the Docker host. Replace `codex` with `claude`, `lmstudio`, `chatgpt`, `hermes`, or `openclaw` to generate that client's setup. ChatGPT uses an outbound-only Secure MCP Tunnel so the homelab does not need a public MCP port.

Then ask:

> Inspect my new Stackarr install. Recommend safe defaults, show me a dry-run, and ask before applying changes.

Use `admin` during setup and `manage` for everyday operation. `observe` is read-only. `unrestricted` deliberately grants complete autonomous control without per-action approval prompts.

## What Stackarr manages

| Area                                     | Examples                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Movies and TV                            | Radarr, Sonarr, Seerr, Plex, Jellyfin                                    |
| Downloads and indexers                   | Transmission, qBittorrent, Prowlarr, Cleanuparr                          |
| Music, books, photos, games, and YouTube | Lidarr, BookOrbit, Immich, RomM, Youtarr                                 |
| Supporting services                      | Bazarr, Recyclarr, Maintainerr, FileFlows, Tdarr, Tracearr, FlareSolverr |
| Operations                               | Setup, health, backups, restores, updates, and migrations                |
| Access                                   | Local-only defaults and optional Cloudflare routes                       |

Stackarr advertises only the agent actions relevant to the apps selected during setup.

When Cleanuparr is enabled, Stackarr keeps its UI on loopback, connects the active torrent client plus Radarr/Sonarr/Lidarr, and applies a local media-context blocklist every five seconds. A download is deleted if any file matches executable, script, shortcut, macro-document, package, or disk-image patterns such as `*.exe`, `*.lnk`, `*.ps1`, or `*.dmg`; normal video and subtitle files remain allowed.

The dashboard uses Portless app URLs by default, keeps pinned apps in the main navigation, and lets you manage each app's local link, Stackarr configuration, and optional Cloudflare route from one Settings panel. Home and Infrastructure adapt their live performance and storage views to the apps and mounted drives that are actually present.

## Safety

- local stdio MCP transport
- launch-time authority profiles that agents cannot change
- typed app actions instead of a generic shell
- approval prompts for destructive actions in `manage` and `admin`
- redacted activity history
- optional `unrestricted` authority for users who want full control

## Documentation

- [Quick start](https://stackarr.app/docs)
- [Docker installation](https://stackarr.app/docs/installation)
- [External storage and safe migration](https://stackarr.app/docs/setup/external-storage)
- [MCP connections](https://stackarr.app/docs/agent/mcp)
- [Hermes and OpenClaw](https://stackarr.app/docs/agent/plugins)
- [Safety and control](https://stackarr.app/docs/agent/safety)
- [Troubleshooting](https://stackarr.app/docs/operations/troubleshooting)
- [Release and container-image policy](docs/RELEASES.md)

Development and contribution guidance lives in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Stackarr is licensed under [GPL-3.0-only](LICENSE).
