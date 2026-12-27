import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import type {
  ActiveView,
  AppConfig,
  AppError,
  DockerAction,
  FileLockResult,
  InfraSnapshot,
  InitialUiState,
  KillTreeReport,
  PortEntry,
  ProcessDetails,
  ProcessEnvResult,
  ServiceAction,
  StopStackReport,
  SystemSnapshot,
  WslAction,
} from "@/types/ipc";

export function isAppError(err: unknown): err is AppError {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    "message" in err &&
    typeof (err as AppError).code === "string" &&
    typeof (err as AppError).message === "string"
  );
}

export function formatError(err: unknown): string {
  if (isAppError(err)) {
    return `${err.message} (${err.code})`;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export const api = {
  getInitialState: () => invoke<InitialUiState>("get_initial_state"),
  setUiFilters: (
    activeView: ActiveView,
    hideSystem: boolean,
    listeningOnly: boolean,
  ) =>
    invoke<InitialUiState>("set_ui_filters", {
      active_view: activeView,
      hide_system: hideSystem,
      listening_only: listeningOnly,
    }),
  dismissTrayError: () => invoke<void>("dismiss_tray_error"),
  getProcessDetails: (pid: number, startTime: number) =>
    invoke<ProcessDetails>("get_process_details", { pid, start_time: startTime }),
  getProcessEnv: (pid: number, startTime: number) =>
    invoke<ProcessEnvResult>("get_process_env", { pid, start_time: startTime }),
  killProcess: (pid: number, startTime: number) =>
    invoke<void>("kill_process", { pid, start_time: startTime }),
  killProcessTree: (pid: number, startTime: number) =>
    invoke<KillTreeReport>("kill_process_tree", { pid, start_time: startTime }),
  findFileLocks: (path: string) => invoke<FileLockResult>("find_file_locks", { path }),
  listPortsNow: () => invoke<PortEntry[]>("list_ports_now"),
  getInfraNow: () => invoke<InfraSnapshot>("get_infra_now"),
  dockerAction: (containerId: string, action: DockerAction) =>
    invoke<void>("docker_action", { container_id: containerId, action }),
  wslAction: (action: WslAction, distro: string | null) =>
    invoke<void>("wsl_action", { action, distro }),
  serviceAction: (serviceName: string, action: ServiceAction) =>
    invoke<void>("service_action", { service_name: serviceName, action }),
  stopDevStack: (
    containerIds: string[],
    serviceNames: string[],
    stopWsl: boolean,
  ) =>
    invoke<StopStackReport>("stop_dev_stack", {
      container_ids: containerIds,
      service_names: serviceNames,
      stop_wsl: stopWsl,
    }),
  openPath: (path: string, reveal: boolean) =>
    invoke<void>("open_path", { path, reveal }),
  openLocalhostUrl: (port: number) =>
    invoke<void>("open_localhost_url", { port }),
  getConfig: () => invoke<AppConfig>("get_config"),
  saveConfig: (cfg: AppConfig) => invoke<AppConfig>("save_config", { cfg }),
};

export function onSystemSnapshot(
  handler: (snapshot: SystemSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<SystemSnapshot>("system-snapshot", (event) => handler(event.payload));
}

export function onPortsSnapshot(
  handler: (ports: PortEntry[]) => void,
): Promise<UnlistenFn> {
  return listen<PortEntry[]>("ports-snapshot", (event) => handler(event.payload));
}

export function onInfraSnapshot(
  handler: (infra: InfraSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<InfraSnapshot>("infra-snapshot", (event) => handler(event.payload));
}

export function onDragDropEvent(
  handler: (payload: DragDropEvent) => void,
): Promise<UnlistenFn> {
  return getCurrentWebview().onDragDropEvent((event) => handler(event.payload));
}
