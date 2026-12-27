import type { PortEntry, ProcessDetails } from "@/types/ipc";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function formatBytesPerSec(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function formatPercent(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return "0.0%";
  return `${Math.min(pct, 100).toFixed(1)}%`;
}

export function formatProcessMarkdown(details: ProcessDetails): string {
  const lines: string[] = [
    `## ${details.display_label} (PID ${details.pid})`,
    "",
    `- **Name:** \`${details.name}\``,
    `- **Category:** \`${details.category}\``,
    `- **Parent PID:** ${details.parent_pid ?? "N/A"}`,
    `- **Child PIDs:** ${details.child_pids.length > 0 ? details.child_pids.join(", ") : "None"}`,
    `- **Executable:** ${details.exe_path ? `\`${details.exe_path}\`` : "_unavailable_"}`,
    `- **CWD:** ${details.cwd ? `\`${details.cwd}\`` : "_unavailable_"}`,
    `- **Command Line:** ${details.cmdline ? `\`${details.cmdline}\`` : "_unavailable_"}`,
  ];

  if (details.ports.length > 0) {
    lines.push("", "### Ports", "");
    lines.push("| Proto | Local Address | Port | State |");
    lines.push("| :--- | :--- | ---: | :--- |");
    for (const p of details.ports) {
      lines.push(`| ${p.protocol.toUpperCase()} | \`${p.local_addr}\` | ${p.port} | ${p.state || "-"} |`);
    }
  }

  return lines.join("\n");
}

export function formatPortsMarkdown(ports: PortEntry[]): string {
  const lines: string[] = [
    "| Proto | Local Address | Port | State | PID | Owner |",
    "| :--- | :--- | ---: | :--- | ---: | :--- |",
  ];
  for (const p of ports) {
    const owner =
      p.owner_kind === "docker_container" && p.docker_container
        ? `${p.docker_container.name} [Docker]`
        : p.owner_kind === "wsl_relay"
          ? "WSL2 Relay"
          : p.display_label || p.process_name || "System";
    lines.push(
      `| ${p.protocol.toUpperCase()} | \`${p.local_addr}\` | ${p.port} | ${p.state || "-"} | ${p.pid ?? "-"} | ${owner} |`,
    );
  }
  return lines.join("\n");
}
