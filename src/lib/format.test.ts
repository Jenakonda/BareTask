import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatBytesPerSec,
  formatPercent,
  formatPortsMarkdown,
  formatProcessMarkdown,
} from "./format";
import type { PortEntry, ProcessDetails } from "@/types/ipc";

describe("format utilities", () => {
  it("formats bytes cleanly across units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-50)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.00 KB");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15.0 MB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.50 GB");
  });

  it("formats bytes per second and percentages", () => {
    expect(formatBytesPerSec(2048)).toBe("2.00 KB/s");
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatPercent(-5)).toBe("0.0%");
    expect(formatPercent(42.345)).toBe("42.3%");
    expect(formatPercent(150)).toBe("100.0%");
  });

  it("formats process details as markdown", () => {
    const details: ProcessDetails = {
      pid: 4200,
      parent_pid: 1000,
      start_time: 1700000000,
      name: "node.exe",
      display_label: "node · baretask (vite)",
      category: "dev_runtimes",
      is_protected: false,
      exe_path: "C:\\Program Files\\nodejs\\node.exe",
      cwd: "C:\\Projects\\BareTask",
      cmdline: "node vite --port 1420 --token [REDACTED]",
      access_denied: false,
      child_pids: [4201, 4202],
      ports: [
        {
          protocol: "tcp",
          local_addr: "127.0.0.1",
          port: 1420,
          state: "LISTEN",
          pid: 4200,
          start_time: 1700000000,
          process_name: "node.exe",
          display_label: "node · baretask (vite)",
          category: "dev_runtimes",
          is_protected: false,
          owner_kind: "process",
          docker_container: null,
        },
      ],
    };

    const md = formatProcessMarkdown(details);
    expect(md).toContain("## node · baretask (vite) (PID 4200)");
    expect(md).toContain("- **Parent PID:** 1000");
    expect(md).toContain("- **Child PIDs:** 4201, 4202");
    expect(md).toContain("`node vite --port 1420 --token [REDACTED]`");
    expect(md).toContain("| TCP | `127.0.0.1` | 1420 | LISTEN |");
  });

  it("formats ports table as markdown with Docker and WSL2 labels", () => {
    const ports: PortEntry[] = [
      {
        protocol: "tcp",
        local_addr: "0.0.0.0",
        port: 5432,
        state: "LISTEN",
        pid: 888,
        start_time: 1700000000,
        process_name: "com.docker.backend.exe",
        display_label: "com.docker.backend.exe",
        category: "docker_wsl",
        is_protected: true,
        owner_kind: "docker_container",
        docker_container: {
          id: "abc123",
          name: "pg-local",
          image: "postgres:16",
        },
      },
      {
        protocol: "tcp",
        local_addr: "127.0.0.1",
        port: 8080,
        state: "LISTEN",
        pid: 999,
        start_time: 1700000000,
        process_name: "wslrelay.exe",
        display_label: "wslrelay.exe",
        category: "docker_wsl",
        is_protected: true,
        owner_kind: "wsl_relay",
        docker_container: null,
      },
    ];

    const md = formatPortsMarkdown(ports);
    expect(md).toContain("| TCP | `0.0.0.0` | 5432 | LISTEN | 888 | pg-local [Docker] |");
    expect(md).toContain("| TCP | `127.0.0.1` | 8080 | LISTEN | 999 | WSL2 Relay |");
  });
});
