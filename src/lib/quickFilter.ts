import type { PortEntry, ProcessSummary } from "@/types/ipc";

export type QuickFilterItem =
  | {
      kind: "port";
      id: string;
      port: PortEntry;
    }
  | {
      kind: "process";
      id: string;
      process: ProcessSummary;
    };

export interface QuickFilterResult {
  mode: "port" | "general";
  items: QuickFilterItem[];
}

const DEFAULT_MAX_ITEMS = 50;

function portItemId(p: PortEntry): string {
  return `port:${p.protocol}:${p.local_addr}:${p.port}:${p.pid ?? "none"}:${p.state}`;
}

function processItemId(p: ProcessSummary): string {
  return `proc:${p.pid}:${p.start_time}`;
}

function scorePortMatch(p: PortEntry, portToken: string): number {
  const portStr = String(p.port);
  let score = 0;
  if (portToken === "") {
    score = p.state === "LISTEN" ? 20 : 10;
  } else if (portStr === portToken) {
    score = 100;
  } else if (portStr.startsWith(portToken)) {
    score = 70;
  } else if (portStr.includes(portToken)) {
    score = 40;
  } else {
    return 0;
  }

  if (p.state === "LISTEN") score += 10;
  if (p.owner_kind === "docker_container") score += 5;
  return score;
}

function matchesPortText(p: PortEntry, queryLower: string): boolean {
  if (String(p.port).includes(queryLower)) return true;
  if (p.display_label?.toLowerCase().includes(queryLower)) return true;
  if (p.process_name?.toLowerCase().includes(queryLower)) return true;
  if (p.docker_container?.name.toLowerCase().includes(queryLower)) return true;
  if (p.docker_container?.image.toLowerCase().includes(queryLower)) return true;
  if (p.pid !== null && String(p.pid) === queryLower) return true;
  return false;
}

function scoreProcessMatch(p: ProcessSummary, queryLower: string): number {
  const pidStr = String(p.pid);
  if (pidStr === queryLower) return 100;

  const labelLower = p.display_label.toLowerCase();
  const nameLower = p.name.toLowerCase();

  if (labelLower === queryLower || nameLower === queryLower) return 90;
  if (labelLower.startsWith(queryLower) || nameLower.startsWith(queryLower)) return 75;
  if (labelLower.includes(queryLower) || nameLower.includes(queryLower)) return 60;
  if (pidStr.startsWith(queryLower)) return 50;
  if (p.ports.some((port) => String(port) === queryLower)) return 55;
  if (p.category.toLowerCase().includes(queryLower)) return 30;
  return 0;
}

export function filterQuickCommandItems(
  query: string,
  processes: readonly ProcessSummary[],
  ports: readonly PortEntry[],
  maxItems: number = DEFAULT_MAX_ITEMS,
): QuickFilterResult {
  const trimmed = query.trim();

  if (trimmed.startsWith(":")) {
    const rawRest = trimmed.slice(1).trim().toLowerCase();
    const [portToken = "", ...extraTokens] = rawRest.split(/\s+/).filter(Boolean);
    const scored: Array<{ score: number; port: PortEntry }> = [];

    for (const p of ports) {
      const baseScore = scorePortMatch(p, portToken);
      if (baseScore === 0) continue;
      if (
        extraTokens.length > 0 &&
        !extraTokens.every((tok) => matchesPortText(p, tok))
      ) {
        continue;
      }
      scored.push({ score: baseScore, port: p });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.port.port - b.port.port;
    });

    return {
      mode: "port",
      items: scored.slice(0, maxItems).map(({ port }) => ({
        kind: "port",
        id: portItemId(port),
        port,
      })),
    };
  }

  if (trimmed === "") {
    const topProcs = [...processes]
      .sort((a, b) => b.cpu_pct - a.cpu_pct || b.ram_bytes - a.ram_bytes)
      .slice(0, maxItems)
      .map<QuickFilterItem>((process) => ({
        kind: "process",
        id: processItemId(process),
        process,
      }));
    return {
      mode: "general",
      items: topProcs,
    };
  }

  const queryLower = trimmed.toLowerCase();
  const scoredItems: Array<{ score: number; item: QuickFilterItem }> = [];

  for (const proc of processes) {
    const score = scoreProcessMatch(proc, queryLower);
    if (score > 0) {
      scoredItems.push({
        score,
        item: { kind: "process", id: processItemId(proc), process: proc },
      });
    }
  }

  for (const p of ports) {
    if (matchesPortText(p, queryLower)) {
      const exactPort = String(p.port) === queryLower;
      const score = exactPort
        ? 95
        : p.owner_kind === "docker_container" &&
            p.docker_container?.name.toLowerCase().includes(queryLower)
          ? 85
          : 45;
      scoredItems.push({
        score,
        item: { kind: "port", id: portItemId(p), port: p },
      });
    }
  }

  scoredItems.sort((a, b) => b.score - a.score);
  return {
    mode: "general",
    items: scoredItems.slice(0, maxItems).map((s) => s.item),
  };
}
