import { create } from "zustand";
import type {
  ActiveView,
  AppConfig,
  InfraSnapshot,
  InitialUiState,
  PortEntry,
  SystemSnapshot,
} from "@/types/ipc";

export interface SelectedProcessRef {
  pid: number;
  start_time: number;
}

export type ToastKind = "info" | "live" | "warn";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

let nextToastId = 1;

interface AppStoreState {
  system: SystemSnapshot | null;
  ports: PortEntry[];
  infra: InfraSnapshot | null;
  config: AppConfig | null;
  activeView: ActiveView;
  hideSystem: boolean;
  listeningOnly: boolean;
  portSearchQuery: string;
  selectedProcess: SelectedProcessRef | null;
  quickBarOpen: boolean;
  settingsOpen: boolean;
  errorBanner: string | null;
  toasts: ToastItem[];

  applyInitialState: (initial: InitialUiState) => void;
  setSystem: (snapshot: SystemSnapshot) => void;
  setPorts: (ports: PortEntry[]) => void;
  setInfra: (infra: InfraSnapshot) => void;
  setConfig: (config: AppConfig) => void;
  setActiveView: (view: ActiveView) => void;
  setHideSystem: (hide: boolean) => void;
  setListeningOnly: (listeningOnly: boolean) => void;
  setPortSearchQuery: (query: string) => void;
  setSelectedProcess: (ref: SelectedProcessRef | null) => void;
  setQuickBarOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setErrorBanner: (message: string | null) => void;
  pushToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id: number) => void;
}

export const useAppStore = create<AppStoreState>((set) => ({
  system: null,
  ports: [],
  infra: null,
  config: null,
  activeView: "processes",
  hideSystem: true,
  listeningOnly: true,
  portSearchQuery: "",
  selectedProcess: null,
  quickBarOpen: false,
  settingsOpen: false,
  errorBanner: null,
  toasts: [],

  applyInitialState: (initial) =>
    set({
      activeView: initial.active_view,
      hideSystem: initial.hide_system,
      listeningOnly: initial.listening_only,
      system: initial.snapshot,
      ports: initial.ports,
    }),
  setSystem: (snapshot) => set({ system: snapshot }),
  setPorts: (ports) => set({ ports }),
  setInfra: (infra) => set({ infra }),
  setConfig: (config) => set({ config }),
  setActiveView: (activeView) => set({ activeView }),
  setHideSystem: (hideSystem) => set({ hideSystem }),
  setListeningOnly: (listeningOnly) => set({ listeningOnly }),
  setPortSearchQuery: (portSearchQuery) => set({ portSearchQuery }),
  setSelectedProcess: (selectedProcess) => set({ selectedProcess }),
  setQuickBarOpen: (quickBarOpen) => set({ quickBarOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setErrorBanner: (errorBanner) => set({ errorBanner }),
  pushToast: (message, kind = "info") => {
    const id = nextToastId++;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, kind }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 2600);
  },
  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
