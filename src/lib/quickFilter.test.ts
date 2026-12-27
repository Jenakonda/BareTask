import { describe, expect, it } from "vitest";
import { filterQuickCommandItems } from "./quickFilter";
import type { PortEntry, ProcessSummary } from "@/types/ipc";

const sampleProcesses: ProcessSummary[] = [
  {
    pid: 1234,
    parent_pid: 100,
    start_time: 1700000000,
    name: "node.exe",
    display_label: "node · baretask (vite)",
    category: "dev_runtimes",
    is_system: false,
    is_protected: false,
    access_limited: false,
    cpu_pct: 5.2,
    ram_bytes: 180_000_000,
    disk_read_bps: 0,
    disk_write_bps: 0,
    ports: [3000],
  },
  {
    pid: 5678,
    parent_pid: 100,
    start_time: 1700000000,
    name: "python.exe",
    display_label: "python · api (uvicorn)",
    category: "dev_runtimes",
    is_system: false,
    is_protected: false,
    access_limited: false,
    cpu_pct: 12.0,
    ram_bytes: 250_000_000,
    disk_read_bps: 0,
    disk_write_bps: 0,
    ports: [8000],
  },
];

const samplePorts: PortEntry[] = [
  {
    protocol: "tcp",
    local_addr: "127.0.0.1",
    port: 3000,
    state: "LISTEN",
    pid: 1234,
    start_time: 1700000000,
    process_name: "node.exe",
    display_label: "node · baretask (vite)",
    category: "dev_runtimes",
    is_protected: false,
    owner_kind: "process",
    docker_container: null,
  },
  {
    protocol: "tcp",
    local_addr: "0.0.0.0",
    port: 5432,
    state: "LISTEN",
    pid: 900,
    start_time: 1700000000,
    process_name: "com.docker.backend.exe",
    display_label: "com.docker.backend.exe",
    category: "docker_wsl",
    is_protected: true,
    owner_kind: "docker_container",
    docker_container: {
      id: "pg-1",
      name: "pg-local",
      image: "postgres:16",
    },
  },
  {
    protocol: "tcp",
    local_addr: "127.0.0.1",
    port: 30001,
    state: "ESTABLISHED",
    pid: 5678,
    start_time: 1700000000,
    process_name: "python.exe",
    display_label: "python · api (uvicorn)",
    category: "dev_runtimes",
    is_protected: false,
    owner_kind: "process",
    docker_container: null,
  },
];

describe("quickFilter", () => {
  it("switches to port mode on leading colon and ranks exact port match first", () => {
    const res = filterQuickCommandItems(":3000", sampleProcesses, samplePorts);
    expect(res.mode).toBe("port");
    expect(res.items).toHaveLength(2);
    expect(res.items[0].kind).toBe("port");
    if (res.items[0].kind === "port") {
      expect(res.items[0].port.port).toBe(3000);
    }
  });

  it("finds Docker container ports in :port mode", () => {
    const res = filterQuickCommandItems(":5432", sampleProcesses, samplePorts);
    expect(res.mode).toBe("port");
    expect(res.items).toHaveLength(1);
    if (res.items[0].kind === "port") {
      expect(res.items[0].port.docker_container?.name).toBe("pg-local");
    }
  });

  it("matches processes by PID, name, and SmartLabel in general mode", () => {
    const byPid = filterQuickCommandItems("1234", sampleProcesses, samplePorts);
    expect(byPid.mode).toBe("general");
    expect(byPid.items[0].kind).toBe("process");
    if (byPid.items[0].kind === "process") {
      expect(byPid.items[0].process.pid).toBe(1234);
    }

    const byLabel = filterQuickCommandItems("uvicorn", sampleProcesses, samplePorts);
    expect(byLabel.items[0].kind).toBe("process");
    if (byLabel.items[0].kind === "process") {
      expect(byLabel.items[0].process.pid).toBe(5678);
    }
  });

  it("matches Docker container name in general mode", () => {
    const res = filterQuickCommandItems("pg-local", sampleProcesses, samplePorts);
    expect(res.mode).toBe("general");
    expect(res.items.some((i) => i.kind === "port" && i.port.port === 5432)).toBe(true);
  });

  it("returns top processes sorted by CPU when query is empty", () => {
    const res = filterQuickCommandItems("   ", sampleProcesses, samplePorts);
    expect(res.mode).toBe("general");
    expect(res.items).toHaveLength(2);
    if (res.items[0].kind === "process") {
      expect(res.items[0].process.pid).toBe(5678);
    }
  });
});
