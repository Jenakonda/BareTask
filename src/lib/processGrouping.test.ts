import { describe, expect, it } from "vitest";
import { flattenGroupedRows, groupAndSortProcesses } from "./processGrouping";
import type { ProcessSummary } from "@/types/ipc";

function makeProc(overrides: Partial<ProcessSummary>): ProcessSummary {
  return {
    pid: 100,
    parent_pid: 1,
    start_time: 1700000000,
    name: "chrome.exe",
    display_label: "chrome.exe",
    category: "browsers",
    is_system: false,
    is_protected: false,
    access_limited: false,
    cpu_pct: 1.5,
    ram_bytes: 100_000_000,
    disk_read_bps: 1000,
    disk_write_bps: 500,
    ports: [],
    ...overrides,
  };
}

describe("processGrouping (Rule 3)", () => {
  it("collapses multiple processes when display_label === name", () => {
    const procs = [
      makeProc({ pid: 10, name: "chrome.exe", display_label: "chrome.exe", cpu_pct: 2, ram_bytes: 200, ports: [9222] }),
      makeProc({ pid: 11, name: "Chrome.exe", display_label: "Chrome.exe", cpu_pct: 3.5, ram_bytes: 300, ports: [9222, 9223] }),
      makeProc({ pid: 12, name: "chrome.exe", display_label: "chrome.exe", cpu_pct: 1.5, ram_bytes: 100 }),
    ];

    const grouped = groupAndSortProcesses(procs, "ram", "desc");
    expect(grouped).toHaveLength(1);
    expect(grouped[0].kind).toBe("group");
    if (grouped[0].kind === "group") {
      expect(grouped[0].groupKey).toBe("chrome.exe");
      expect(grouped[0].count).toBe(3);
      expect(grouped[0].cpu_pct).toBeCloseTo(7.0);
      expect(grouped[0].ram_bytes).toBe(600);
      expect(grouped[0].ports).toEqual([9222, 9223]);
      expect(grouped[0].children.map((c) => c.pid)).toEqual([11, 10, 12]);
    }
  });

  it("keeps processes with unique SmartLabels separate from plain ones", () => {
    const procs = [
      makeProc({
        pid: 20,
        name: "node.exe",
        display_label: "node · baretask (vite)",
        category: "dev_runtimes",
        ram_bytes: 500,
      }),
      makeProc({
        pid: 21,
        name: "node.exe",
        display_label: "node · api (tsx)",
        category: "dev_runtimes",
        ram_bytes: 400,
      }),
      makeProc({
        pid: 22,
        name: "node.exe",
        display_label: "node.exe",
        category: "dev_runtimes",
        ram_bytes: 150,
      }),
      makeProc({
        pid: 23,
        name: "node.exe",
        display_label: "node.exe",
        category: "dev_runtimes",
        ram_bytes: 100,
      }),
    ];

    const grouped = groupAndSortProcesses(procs, "ram", "desc");
    expect(grouped).toHaveLength(3);
    expect(grouped[0].kind).toBe("process");
    expect(grouped[1].kind).toBe("process");
    expect(grouped[2].kind).toBe("group");
    if (grouped[2].kind === "group") {
      expect(grouped[2].count).toBe(2);
      expect(grouped[2].ram_bytes).toBe(250);
    }
  });

  it("does not group a single process whose display_label === name", () => {
    const procs = [
      makeProc({ pid: 30, name: "firefox.exe", display_label: "firefox.exe" }),
    ];
    const grouped = groupAndSortProcesses(procs, "cpu", "desc");
    expect(grouped).toHaveLength(1);
    expect(grouped[0].kind).toBe("process");
  });

  it("flattens expanded groups into child rows", () => {
    const procs = [
      makeProc({ pid: 10, name: "chrome.exe", display_label: "chrome.exe", ram_bytes: 200 }),
      makeProc({ pid: 11, name: "chrome.exe", display_label: "chrome.exe", ram_bytes: 300 }),
    ];

    const grouped = groupAndSortProcesses(procs, "ram", "desc");
    expect(flattenGroupedRows(grouped, new Set())).toHaveLength(1);

    const expanded = flattenGroupedRows(grouped, new Set(["chrome.exe"]));
    expect(expanded).toHaveLength(3);
    expect(expanded[0].kind).toBe("group");
    expect(expanded[1].kind).toBe("process");
    if (expanded[1].kind === "process") {
      expect(expanded[1].isChild).toBe(true);
      expect(expanded[1].process.pid).toBe(11);
    }
  });
});
