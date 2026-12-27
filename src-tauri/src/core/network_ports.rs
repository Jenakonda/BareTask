use std::collections::{HashMap, HashSet};

use netstat2::{
    get_sockets_info, AddressFamilyFlags, ProtocolFlags, ProtocolSocketInfo, TcpState,
};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ContainerPortBinding, DockerContainerInfo, DockerContainerState, DockerPortOwner, PortEntry,
    PortOwnerKind, PortProtocol, ProcessCategory,
};
use crate::state::ProcessSnapshotIndex;
use crate::utils::win_guard;

const DOCKER_PROXY_NAMES: &[&str] = &[
    "com.docker.backend.exe",
    "vpnkit.exe",
    "docker-proxy.exe",
];

const WSL_RELAY_NAME: &str = "wslrelay.exe";

#[derive(Debug, Clone)]
pub struct RawSocketRecord {
    pub protocol: PortProtocol,
    pub local_addr: String,
    pub port: u16,
    pub state: String,
    pub pid: Option<u32>,
}

pub fn is_docker_proxy_process(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    DOCKER_PROXY_NAMES.iter().any(|&p| p == lower)
}

pub fn is_wsl_relay_process(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case(WSL_RELAY_NAME)
}

fn canonical_tcp_state(state: TcpState) -> &'static str {
    match state {
        TcpState::Closed => "CLOSED",
        TcpState::Listen => "LISTEN",
        TcpState::SynSent => "SYN_SENT",
        TcpState::SynReceived => "SYN_RCVD",
        TcpState::Established => "ESTABLISHED",
        TcpState::FinWait1 => "FIN_WAIT1",
        TcpState::FinWait2 => "FIN_WAIT2",
        TcpState::CloseWait => "CLOSE_WAIT",
        TcpState::Closing => "CLOSING",
        TcpState::LastAck => "LAST_ACK",
        TcpState::TimeWait => "TIME_WAIT",
        TcpState::DeleteTcb => "DELETE_TCB",
        TcpState::Unknown => "UNKNOWN",
    }
}

fn binding_matches_socket(
    binding: &ContainerPortBinding,
    protocol: PortProtocol,
    local_addr: &str,
    port: u16,
) -> bool {
    if binding.protocol != protocol || binding.host_port != port {
        return false;
    }

    match binding.host_ip.as_deref().map(str::trim) {
        None | Some("") | Some("0.0.0.0") | Some("::") => true,
        Some(host_ip) => host_ip.eq_ignore_ascii_case(local_addr),
    }
}

fn find_matching_docker_container(
    containers: &[DockerContainerInfo],
    protocol: PortProtocol,
    local_addr: &str,
    port: u16,
) -> Option<DockerPortOwner> {
    // Prefer running containers first, then fall back to any matching container.
    let running_match = containers
        .iter()
        .filter(|c| c.state == DockerContainerState::Running)
        .find(|c| {
            c.ports
                .iter()
                .any(|b| binding_matches_socket(b, protocol, local_addr, port))
        });

    let matched = running_match.or_else(|| {
        containers.iter().find(|c| {
            c.ports
                .iter()
                .any(|b| binding_matches_socket(b, protocol, local_addr, port))
        })
    })?;

    Some(DockerPortOwner {
        id: matched.id.clone(),
        name: matched.name.clone(),
        image: matched.image.clone(),
    })
}

pub fn build_port_entries(
    raw_sockets: Vec<RawSocketRecord>,
    process_index: &ProcessSnapshotIndex,
    docker_containers: Option<&[DockerContainerInfo]>,
) -> Vec<PortEntry> {
    let mut seen: HashSet<(PortProtocol, String, u16, Option<u32>, String)> =
        HashSet::with_capacity(raw_sockets.len());
    let mut entries = Vec::with_capacity(raw_sockets.len());

    for raw in raw_sockets {
        let normalized_pid = raw.pid.filter(|&p| p > 0);
        let dedup_key = (
            raw.protocol,
            raw.local_addr.clone(),
            raw.port,
            normalized_pid,
            raw.state.clone(),
        );
        if !seen.insert(dedup_key) {
            continue;
        }

        let Some(pid) = normalized_pid else {
            entries.push(PortEntry {
                protocol: raw.protocol,
                local_addr: raw.local_addr,
                port: raw.port,
                state: raw.state,
                pid: None,
                start_time: None,
                process_name: None,
                display_label: None,
                category: Some(ProcessCategory::System),
                is_protected: true,
                owner_kind: PortOwnerKind::System,
                docker_container: None,
            });
            continue;
        };

        let proc_summary = process_index
            .by_pid
            .get(&pid)
            .and_then(|&idx| process_index.all_processes.get(idx));

        let process_name = proc_summary.map(|p| p.name.clone());
        let proc_display_label = proc_summary.map(|p| p.display_label.clone());
        let category = proc_summary.map(|p| p.category);
        let start_time = proc_summary.map(|p| p.start_time);
        let is_system = proc_summary.map(|p| p.is_system).unwrap_or(pid <= 4);
        let mut is_protected = proc_summary
            .map(|p| p.is_protected)
            .unwrap_or_else(|| {
                win_guard::is_protected_process(pid, process_name.as_deref().unwrap_or(""))
            });

        let mut docker_container = None;
        let mut display_label = proc_display_label;

        let owner_kind = if pid <= 4 || is_system {
            is_protected = true;
            PortOwnerKind::System
        } else if let Some(ref name) = process_name {
            if is_docker_proxy_process(name) {
                is_protected = true;
                if let Some(containers) = docker_containers {
                    if let Some(owner) = find_matching_docker_container(
                        containers,
                        raw.protocol,
                        &raw.local_addr,
                        raw.port,
                    ) {
                        display_label = Some(owner.name.clone());
                        docker_container = Some(owner);
                        PortOwnerKind::DockerContainer
                    } else {
                        PortOwnerKind::Process
                    }
                } else {
                    PortOwnerKind::Process
                }
            } else if is_wsl_relay_process(name) {
                is_protected = true;
                PortOwnerKind::WslRelay
            } else {
                PortOwnerKind::Process
            }
        } else {
            PortOwnerKind::Process
        };

        entries.push(PortEntry {
            protocol: raw.protocol,
            local_addr: raw.local_addr,
            port: raw.port,
            state: raw.state,
            pid: Some(pid),
            start_time,
            process_name,
            display_label,
            category,
            is_protected,
            owner_kind,
            docker_container,
        });
    }

    entries.sort_by(|a, b| {
        a.port
            .cmp(&b.port)
            .then_with(|| {
                let ap = matches!(a.protocol, PortProtocol::Udp);
                let bp = matches!(b.protocol, PortProtocol::Udp);
                ap.cmp(&bp)
            })
            .then_with(|| a.local_addr.cmp(&b.local_addr))
            .then_with(|| a.state.cmp(&b.state))
            .then_with(|| a.pid.cmp(&b.pid))
    });

    entries
}

pub fn collect_ports(
    process_index: &ProcessSnapshotIndex,
    docker_containers: Option<&[DockerContainerInfo]>,
) -> AppResult<Vec<PortEntry>> {
    let af_flags = AddressFamilyFlags::IPV4 | AddressFamilyFlags::IPV6;
    let proto_flags = ProtocolFlags::TCP | ProtocolFlags::UDP;

    let sockets = get_sockets_info(af_flags, proto_flags).map_err(|err| {
        AppError::new(
            ErrorCode::IoError,
            format!("Failed to enumerate network sockets: {err}"),
        )
    })?;

    let mut raw_records = Vec::with_capacity(sockets.len());
    for si in sockets {
        let (protocol, local_addr, port, state) = match si.protocol_socket_info {
            ProtocolSocketInfo::Tcp(tcp) => (
                PortProtocol::Tcp,
                tcp.local_addr.to_string(),
                tcp.local_port,
                canonical_tcp_state(tcp.state).to_string(),
            ),
            ProtocolSocketInfo::Udp(udp) => (
                PortProtocol::Udp,
                udp.local_addr.to_string(),
                udp.local_port,
                String::new(),
            ),
        };

        if si.associated_pids.is_empty() {
            raw_records.push(RawSocketRecord {
                protocol,
                local_addr,
                port,
                state,
                pid: None,
            });
        } else {
            for pid in si.associated_pids {
                raw_records.push(RawSocketRecord {
                    protocol,
                    local_addr: local_addr.clone(),
                    port,
                    state: state.clone(),
                    pid: if pid == 0 { None } else { Some(pid) },
                });
            }
        }
    }

    Ok(build_port_entries(
        raw_records,
        process_index,
        docker_containers,
    ))
}

pub fn listening_ports_by_pid(ports: &[PortEntry]) -> HashMap<u32, Vec<u16>> {
    let mut map: HashMap<u32, Vec<u16>> = HashMap::new();
    for entry in ports {
        let is_listening = (entry.protocol == PortProtocol::Tcp && entry.state == "LISTEN")
            || entry.protocol == PortProtocol::Udp;
        if !is_listening {
            continue;
        }
        if let Some(pid) = entry.pid {
            map.entry(pid).or_default().push(entry.port);
        }
    }
    for port_list in map.values_mut() {
        port_list.sort_unstable();
        port_list.dedup();
    }
    map
}

pub fn docker_proxy_port_signature(ports: &[PortEntry]) -> Vec<(PortProtocol, u16, String)> {
    let mut sig: Vec<(PortProtocol, u16, String)> = ports
        .iter()
        .filter(|entry| {
            let is_listening = (entry.protocol == PortProtocol::Tcp && entry.state == "LISTEN")
                || entry.protocol == PortProtocol::Udp;
            is_listening
                && entry
                    .process_name
                    .as_deref()
                    .map(is_docker_proxy_process)
                    .unwrap_or(false)
        })
        .map(|entry| (entry.protocol, entry.port, entry.local_addr.clone()))
        .collect();

    sig.sort_by(|a, b| {
        let ap = matches!(a.0, PortProtocol::Udp);
        let bp = matches!(b.0, PortProtocol::Udp);
        a.1.cmp(&b.1)
            .then_with(|| ap.cmp(&bp))
            .then_with(|| a.2.cmp(&b.2))
    });
    sig.dedup();
    sig
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ProcessSummary;

    fn make_process_index(procs: Vec<ProcessSummary>) -> ProcessSnapshotIndex {
        let mut by_pid = HashMap::new();
        for (idx, p) in procs.iter().enumerate() {
            by_pid.insert(p.pid, idx);
        }
        ProcessSnapshotIndex {
            all_processes: procs,
            by_pid,
            ..Default::default()
        }
    }

    fn sample_proc(
        pid: u32,
        name: &str,
        category: ProcessCategory,
        is_system: bool,
        is_protected: bool,
    ) -> ProcessSummary {
        ProcessSummary {
            pid,
            parent_pid: None,
            start_time: 1_700_000_000,
            name: name.to_string(),
            display_label: name.to_string(),
            category,
            is_system,
            is_protected,
            access_limited: false,
            cpu_pct: 0.0,
            ram_bytes: 0,
            disk_read_bps: 0,
            disk_write_bps: 0,
            ports: Vec::new(),
        }
    }

    #[test]
    fn dedup_preserves_listen_alongside_established() {
        let idx = make_process_index(vec![sample_proc(
            1000,
            "node.exe",
            ProcessCategory::DevRuntimes,
            false,
            false,
        )]);

        let raw = vec![
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 3000,
                state: "LISTEN".to_string(),
                pid: Some(1000),
            },
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 3000,
                state: "ESTABLISHED".to_string(),
                pid: Some(1000),
            },
            // Exact duplicate of ESTABLISHED should be deduplicated
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 3000,
                state: "ESTABLISHED".to_string(),
                pid: Some(1000),
            },
        ];

        let entries = build_port_entries(raw, &idx, None);
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|e| e.state == "LISTEN"));
        assert!(entries.iter().any(|e| e.state == "ESTABLISHED"));

        let listening = listening_ports_by_pid(&entries);
        assert_eq!(listening.get(&1000), Some(&vec![3000]));
    }

    #[test]
    fn maps_pid_zero_and_empty_to_none_system() {
        let idx = ProcessSnapshotIndex::default();
        let raw = vec![
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "0.0.0.0".to_string(),
                port: 80,
                state: "LISTEN".to_string(),
                pid: Some(0),
            },
            RawSocketRecord {
                protocol: PortProtocol::Udp,
                local_addr: "::".to_string(),
                port: 5353,
                state: String::new(),
                pid: None,
            },
        ];

        let entries = build_port_entries(raw, &idx, None);
        assert_eq!(entries.len(), 2);
        for entry in entries {
            assert_eq!(entry.pid, None);
            assert_eq!(entry.owner_kind, PortOwnerKind::System);
            assert!(entry.is_protected);
        }
    }

    #[test]
    fn cross_maps_docker_ports_with_wildcard_and_specific_ip_and_marks_wslrelay() {
        let idx = make_process_index(vec![
            sample_proc(
                2001,
                "com.docker.backend.exe",
                ProcessCategory::DockerWsl,
                false,
                true,
            ),
            sample_proc(
                2002,
                "vpnkit.exe",
                ProcessCategory::DockerWsl,
                false,
                true,
            ),
            sample_proc(
                2003,
                "wslrelay.exe",
                ProcessCategory::DockerWsl,
                false,
                true,
            ),
        ]);

        let containers = vec![
            DockerContainerInfo {
                id: "c1".to_string(),
                name: "pg-local".to_string(),
                image: "postgres:16".to_string(),
                state: DockerContainerState::Running,
                status_text: "Up 2 hours".to_string(),
                ports: vec![ContainerPortBinding {
                    host_ip: Some("0.0.0.0".to_string()),
                    host_port: 5432,
                    container_port: 5432,
                    protocol: PortProtocol::Tcp,
                }],
            },
            DockerContainerInfo {
                id: "c2".to_string(),
                name: "redis-ipv6".to_string(),
                image: "redis:7".to_string(),
                state: DockerContainerState::Running,
                status_text: "Up 1 hour".to_string(),
                ports: vec![ContainerPortBinding {
                    host_ip: Some("::".to_string()),
                    host_port: 6379,
                    container_port: 6379,
                    protocol: PortProtocol::Tcp,
                }],
            },
            DockerContainerInfo {
                id: "c3".to_string(),
                name: "specific-ip".to_string(),
                image: "nginx:alpine".to_string(),
                state: DockerContainerState::Running,
                status_text: "Up 10 mins".to_string(),
                ports: vec![ContainerPortBinding {
                    host_ip: Some("127.0.0.2".to_string()),
                    host_port: 8080,
                    container_port: 80,
                    protocol: PortProtocol::Tcp,
                }],
            },
        ];

        let raw = vec![
            // Wildcard 0.0.0.0 binding should match 127.0.0.1 socket
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 5432,
                state: "LISTEN".to_string(),
                pid: Some(2001),
            },
            // Wildcard :: binding should match ::1 socket
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "::1".to_string(),
                port: 6379,
                state: "LISTEN".to_string(),
                pid: Some(2002),
            },
            // Specific IP 127.0.0.2 matches exact address
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.2".to_string(),
                port: 8080,
                state: "LISTEN".to_string(),
                pid: Some(2001),
            },
            // Specific IP 127.0.0.2 must NOT match 127.0.0.1
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 8080,
                state: "LISTEN".to_string(),
                pid: Some(2001),
            },
            // WSL2 relay
            RawSocketRecord {
                protocol: PortProtocol::Tcp,
                local_addr: "127.0.0.1".to_string(),
                port: 5173,
                state: "LISTEN".to_string(),
                pid: Some(2003),
            },
        ];

        let entries = build_port_entries(raw, &idx, Some(&containers));

        let pg = entries
            .iter()
            .find(|e| e.port == 5432)
            .expect("pg port present");
        assert_eq!(pg.owner_kind, PortOwnerKind::DockerContainer);
        assert_eq!(
            pg.docker_container.as_ref().map(|d| d.name.as_str()),
            Some("pg-local")
        );

        let redis = entries
            .iter()
            .find(|e| e.port == 6379)
            .expect("redis port present");
        assert_eq!(redis.owner_kind, PortOwnerKind::DockerContainer);
        assert_eq!(
            redis.docker_container.as_ref().map(|d| d.name.as_str()),
            Some("redis-ipv6")
        );

        let exact_match = entries
            .iter()
            .find(|e| e.port == 8080 && e.local_addr == "127.0.0.2")
            .expect("exact ip match");
        assert_eq!(exact_match.owner_kind, PortOwnerKind::DockerContainer);
        assert_eq!(
            exact_match
                .docker_container
                .as_ref()
                .map(|d| d.name.as_str()),
            Some("specific-ip")
        );

        let non_match = entries
            .iter()
            .find(|e| e.port == 8080 && e.local_addr == "127.0.0.1")
            .expect("non-matching ip");
        assert_eq!(non_match.owner_kind, PortOwnerKind::Process);
        assert!(non_match.docker_container.is_none());

        let wsl = entries
            .iter()
            .find(|e| e.port == 5173)
            .expect("wsl port present");
        assert_eq!(wsl.owner_kind, PortOwnerKind::WslRelay);
        assert!(wsl.is_protected);
    }
}
