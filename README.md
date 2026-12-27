<p align="center">
  <img src=".github/assets/hero.svg" alt="BareTask — Windows Developer Task Manager" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Jenakonda/BareTask/releases/latest">
    <img src="https://img.shields.io/github/v/release/Jenakonda/BareTask?style=flat-square&color=EB622B&labelColor=131417" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-131417?style=flat-square&logo=windows&logoColor=F1F2F4" alt="Windows 10/11 x64" />
  <img src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-131417?style=flat-square&logo=tauri&logoColor=EB622B" alt="Tauri v2 + Rust" />
  <img src="https://img.shields.io/badge/Tray%20RAM-~4%20MB-131417?style=flat-square&color=63B080&labelColor=131417" alt="Tray RAM ~4 MB" />
</p>

**BareTask** is a fast, keyboard-first Windows developer task manager built with **Tauri v2** and **Rust**. It replaces the daily juggle between Task Manager, `netstat -ano`, `resmon.exe`, Docker Desktop, and `services.msc` — while idling at **~4 MB RAM** in the system tray.

---

### Features

| Module | What it does |
| :--- | :--- |
| **Processes** | Hides Windows system noise by default, collapses duplicates (`chrome.exe (28)`), labels dev runtimes via `SmartLabel` (`node · baretask (vite)`), and executes safe top-down **Kill Tree**. |
| **Ports & Docker Mapping** | Lists local TCP/UDP sockets, maps Docker proxy ports (`com.docker.backend.exe`, `vpnkit.exe`) directly to container names with **Stop Container**, and opens TCP ports in the browser. |
| **Non-UAC File Locks** | Drag-and-drop any locked file or folder (`node_modules`, `.git`) to locate blockers across live `CWD`, loaded modules, and Windows Restart Manager — without administrator rights. |
| **Infrastructure Deck** | Manage Docker containers (Named Pipe), WSL2 distros (with graceful Docker Desktop shutdown before `wsl --shutdown`), local DB Windows Services (short-lived UAC helper), and one-click **Stop Dev Stack**. |
| **Command Palette (`Ctrl+K`)** | Filter processes by name/PID or jump straight to ports with `:3000` / `:5432` and stop them from the keyboard. |
| **Secret Redaction** | Masks tokens, passwords, URI credentials, and sensitive env keys (`[REDACTED]`) in Rust before anything reaches the UI or clipboard. |

---

### Idle-Teardown Tray Architecture

<p align="center">
  <img src=".github/assets/lifecycle.svg" alt="Idle-Teardown Tray Lifecycle" width="100%" />
</p>

---

### Download & Install

Grab the latest Windows build from **[Releases](https://github.com/Jenakonda/BareTask/releases/latest)**:

- **`BareTask_*_x64-setup.exe`** — NSIS installer *(recommended)*
- **`BareTask_*_x64_en-US.msi`** — standard Windows MSI installer
- **`baretask.exe`** — standalone portable binary *(requires Windows WebView2 Runtime)*

---

### Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Alt+P` | Summon / focus BareTask globally *(configurable in Settings)* |
| `Ctrl+K` | Open Command Palette (`:3000` switches to port mode) |
| `↑` / `↓` + `Enter` | Navigate and inspect process / jump to port |
| `Ctrl+Backspace` | `Kill Tree` or `Stop Container` directly from Command Palette |
| `Esc` | Close modal / inspector, or hide window to system tray |

---

### Build from Source

Requires **Node.js 20+**, **Rust 1.80+**, and **WebView2** on Windows 10/11 x64:

```powershell
git clone https://github.com/Jenakonda/BareTask.git
cd BareTask
npm install
npm run tauri build
```

Run tests & static analysis:

```powershell
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run typecheck
npm test
```
