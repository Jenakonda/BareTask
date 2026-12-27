import type { ProcessCategory, ProcessSummary } from "@/types/ipc";

export type ProcessSortKey = "cpu" | "ram" | "disk" | "name" | "pid";
export type SortDirection = "asc" | "desc";

export interface ProcessGroupRow {
  kind: "group";
  groupKey: string;
  name: string;
  category: ProcessCategory;
  count: number;
  cpu_pct: number;
  ram_bytes: number;
  disk_read_bps: number;
  disk_write_bps: number;
  ports: number[];
  children: ProcessSummary[];
}

export interface ProcessSingleRow {
  kind: "process";
  process: ProcessSummary;
}

export type GroupedProcessRow = ProcessGroupRow | ProcessSingleRow;

export type FlatProcessRow =
  | { kind: "group"; group: ProcessGroupRow }
  | { kind: "process"; process: ProcessSummary; isChild: boolean };

function compareProcesses(
  a: ProcessSummary,
  b: ProcessSummary,
  sortKey: ProcessSortKey,
  direction: SortDirection,
): number {
  const dir = direction === "asc" ? 1 : -1;
  let diff = 0;
  switch (sortKey) {
    case "cpu":
      diff = a.cpu_pct - b.cpu_pct;
      break;
    case "ram":
      diff = a.ram_bytes - b.ram_bytes;
      break;
    case "disk":
      diff = a.disk_read_bps + a.disk_write_bps - (b.disk_read_bps + b.disk_write_bps);
      break;
    case "name":
      diff = a.display_label.localeCompare(b.display_label, undefined, {
        sensitivity: "base",
      });
      break;
    case "pid":
      diff = a.pid - b.pid;
      break;
  }
  if (diff !== 0) return diff * dir;
  return a.pid - b.pid;
}

function rowMetric(row: GroupedProcessRow, sortKey: ProcessSortKey): number | string {
  if (row.kind === "group") {
    switch (sortKey) {
      case "cpu":
        return row.cpu_pct;
      case "ram":
        return row.ram_bytes;
      case "disk":
        return row.disk_read_bps + row.disk_write_bps;
      case "name":
        return row.name;
      case "pid":
        return row.children[0]?.pid ?? 0;
    }
  }
  switch (sortKey) {
    case "cpu":
      return row.process.cpu_pct;
    case "ram":
      return row.process.ram_bytes;
    case "disk":
      return row.process.disk_read_bps + row.process.disk_write_bps;
    case "name":
      return row.process.display_label;
    case "pid":
      return row.process.pid;
  }
}

function compareGroupedRows(
  a: GroupedProcessRow,
  b: GroupedProcessRow,
  sortKey: ProcessSortKey,
  direction: SortDirection,
): number {
  const dir = direction === "asc" ? 1 : -1;
  const va = rowMetric(a, sortKey);
  const vb = rowMetric(b, sortKey);
  let diff = 0;
  if (typeof va === "string" && typeof vb === "string") {
    diff = va.localeCompare(vb, undefined, { sensitivity: "base" });
  } else {
    diff = (va as number) - (vb as number);
  }
  if (diff !== 0) return diff * dir;

  const nameA = a.kind === "group" ? a.name : a.process.display_label;
  const nameB = b.kind === "group" ? b.name : b.process.display_label;
  const nameDiff = nameA.localeCompare(nameB, undefined, { sensitivity: "base" });
  if (nameDiff !== 0) return nameDiff;

  const pidA = a.kind === "group" ? (a.children[0]?.pid ?? 0) : a.process.pid;
  const pidB = b.kind === "group" ? (b.children[0]?.pid ?? 0) : b.process.pid;
  return pidA - pidB;
}

/**
 * Grouped Flat grouping per Zero-Decision Rule 3:
 * - Collapse processes into a group ONLY when `display_label === name`
 *   and count of processes with that `name.toLowerCase()` is > 1.
 * - Processes with unique SmartLabels (`display_label !== name`) stay separate.
 */
export function groupAndSortProcesses(
  processes: readonly ProcessSummary[],
  sortKey: ProcessSortKey = "ram",
  direction: SortDirection = "desc",
): GroupedProcessRow[] {
  const plainBuckets = new Map<string, ProcessSummary[]>();
  const rows: GroupedProcessRow[] = [];

  for (const proc of processes) {
    if (proc.display_label === proc.name) {
      const key = proc.name.toLowerCase();
      const bucket = plainBuckets.get(key);
      if (bucket) {
        bucket.push(proc);
      } else {
        plainBuckets.set(key, [proc]);
      }
    } else {
      rows.push({ kind: "process", process: proc });
    }
  }

  for (const [groupKey, bucket] of plainBuckets) {
    if (bucket.length === 1) {
      rows.push({ kind: "process", process: bucket[0] });
      continue;
    }

    const sortedChildren = [...bucket].sort((a, b) =>
      compareProcesses(a, b, sortKey, direction),
    );
    let cpuSum = 0;
    let ramSum = 0;
    let diskReadSum = 0;
    let diskWriteSum = 0;
    const portSet = new Set<number>();

    for (const child of sortedChildren) {
      cpuSum += child.cpu_pct;
      ramSum += child.ram_bytes;
      diskReadSum += child.disk_read_bps;
      diskWriteSum += child.disk_write_bps;
      for (const p of child.ports) {
        portSet.add(p);
      }
    }

    const first = sortedChildren[0];
    rows.push({
      kind: "group",
      groupKey,
      name: first.name,
      category: first.category,
      count: sortedChildren.length,
      cpu_pct: Math.min(cpuSum, 100),
      ram_bytes: ramSum,
      disk_read_bps: diskReadSum,
      disk_write_bps: diskWriteSum,
      ports: Array.from(portSet).sort((a, b) => a - b),
      children: sortedChildren,
    });
  }

  rows.sort((a, b) => compareGroupedRows(a, b, sortKey, direction));
  return rows;
}

export function flattenGroupedRows(
  rows: readonly GroupedProcessRow[],
  expandedGroupKeys: ReadonlySet<string>,
): FlatProcessRow[] {
  const flat: FlatProcessRow[] = [];
  for (const row of rows) {
    if (row.kind === "group") {
      flat.push({ kind: "group", group: row });
      if (expandedGroupKeys.has(row.groupKey)) {
        for (const child of row.children) {
          flat.push({ kind: "process", process: child, isChild: true });
        }
      }
    } else {
      flat.push({ kind: "process", process: row.process, isChild: false });
    }
  }
  return flat;
}
