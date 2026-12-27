use std::time::Duration;

use bollard::container::{
    ListContainersOptions, RestartContainerOptions, StartContainerOptions, StopContainerOptions,
};
use bollard::secret::{ContainerSummary, Port, PortTypeEnum};
use bollard::{Docker, API_DEFAULT_VERSION};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ContainerPortBinding, DockerAction, DockerContainerInfo, DockerContainerState, PortProtocol,
};

const DEFAULT_DOCKER_PIPE: &str = r"\\.\pipe\docker_engine";
const DOCKER_LIST_TIMEOUT: Duration = Duration::from_secs(2);
const DOCKER_ACTION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq)]
enum LocalDockerEndpoint {
    NamedPipe(String),
    Http(String),
    DefaultPipe,
}

fn normalize_local_npipe(rest: &str) -> Option<String> {
    let trimmed = rest.trim().trim_start_matches(['/', '\\']);
    let lower = trimmed.to_ascii_lowercase();
    let pipe_suffix = lower
        .strip_prefix("./pipe/")
        .or_else(|| lower.strip_prefix(".\\pipe\\"))
        .or_else(|| lower.strip_prefix("localhost/pipe/"))
        .or_else(|| lower.strip_prefix("localhost\\pipe\\"))
        .map(|s| &trimmed[trimmed.len() - s.len()..])?;

    let pipe_name = pipe_suffix.replace('/', "\\");
    if pipe_name.is_empty() {
        return None;
    }
    Some(format!(r"\\.\pipe\{pipe_name}"))
}

fn is_loopback_authority(authority: &str) -> bool {
    let host_port = authority.split('/').next().unwrap_or("").trim();
    if host_port.is_empty() {
        return false;
    }
    // Strip optional userinfo (user@host) just in case
    let host_port = host_port.rsplit('@').next().unwrap_or(host_port);

    if let Some(rest) = host_port.strip_prefix('[') {
        if let Some(end_bracket) = rest.find(']') {
            let ipv6_host = &rest[..end_bracket];
            return ipv6_host.eq_ignore_ascii_case("::1");
        }
        return false;
    }

    let host = host_port.split(':').next().unwrap_or("");
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1"
}

fn resolve_local_docker_endpoint(docker_host: Option<&str>) -> LocalDockerEndpoint {
    let Some(raw) = docker_host.map(str::trim).filter(|s| !s.is_empty()) else {
        return LocalDockerEndpoint::DefaultPipe;
    };

    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("npipe://") {
        let rest = &raw["npipe://".len()..];
        if let Some(pipe_path) = normalize_local_npipe(rest) {
            return LocalDockerEndpoint::NamedPipe(pipe_path);
        }
        return LocalDockerEndpoint::DefaultPipe;
    }

    if let Some(rest) = lower
        .strip_prefix("tcp://")
        .map(|_| &raw["tcp://".len()..])
        .or_else(|| {
            lower
                .strip_prefix("http://")
                .map(|_| &raw["http://".len()..])
        })
    {
        if is_loopback_authority(rest) {
            let authority = rest.trim_end_matches('/');
            return LocalDockerEndpoint::Http(format!("http://{authority}"));
        }
        return LocalDockerEndpoint::DefaultPipe;
    }

    // Remote schemes (https://, ssh://, unix://, etc.) are ignored.
    LocalDockerEndpoint::DefaultPipe
}

fn connect_local_docker(timeout: Duration) -> AppResult<Docker> {
    let env_host = std::env::var("DOCKER_HOST").ok();
    let endpoint = resolve_local_docker_endpoint(env_host.as_deref());
    let timeout_secs = timeout.as_secs().max(1);

    let result = match endpoint {
        LocalDockerEndpoint::DefaultPipe => {
            Docker::connect_with_named_pipe(DEFAULT_DOCKER_PIPE, timeout_secs, API_DEFAULT_VERSION)
        }
        LocalDockerEndpoint::NamedPipe(pipe) => {
            Docker::connect_with_named_pipe(&pipe, timeout_secs, API_DEFAULT_VERSION)
        }
        LocalDockerEndpoint::Http(url) => {
            Docker::connect_with_http(&url, timeout_secs, API_DEFAULT_VERSION)
        }
    };

    result.map_err(|err| {
        AppError::new(
            ErrorCode::DockerUnavailable,
            format!("Failed to connect to local Docker daemon: {err}"),
        )
    })
}

fn map_container_state(state: Option<&str>) -> DockerContainerState {
    match state.unwrap_or("").to_ascii_lowercase().as_str() {
        "running" => DockerContainerState::Running,
        "exited" => DockerContainerState::Exited,
        "paused" => DockerContainerState::Paused,
        "restarting" => DockerContainerState::Restarting,
        "created" => DockerContainerState::Created,
        "dead" => DockerContainerState::Dead,
        _ => DockerContainerState::Unknown,
    }
}

fn map_port_binding(port: &Port) -> Option<ContainerPortBinding> {
    let host_port = port.public_port?;
    if host_port == 0 {
        return None;
    }
    let protocol = match port.typ {
        Some(PortTypeEnum::TCP) => PortProtocol::Tcp,
        Some(PortTypeEnum::UDP) => PortProtocol::Udp,
        _ => return None,
    };
    let host_ip = port
        .ip
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    Some(ContainerPortBinding {
        host_ip,
        host_port,
        container_port: port.private_port,
        protocol,
    })
}

fn map_container_summary(summary: ContainerSummary) -> DockerContainerInfo {
    let id = summary.id.unwrap_or_default();
    let name = summary
        .names
        .as_ref()
        .and_then(|names| names.first())
        .map(|n| n.trim_start_matches('/').to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| id.chars().take(12).collect());
    let image = summary.image.unwrap_or_default();
    let state = map_container_state(summary.state.as_deref());
    let status_text = summary.status.unwrap_or_default();
    let ports = summary
        .ports
        .unwrap_or_default()
        .iter()
        .filter_map(map_port_binding)
        .collect();

    DockerContainerInfo {
        id,
        name,
        image,
        state,
        status_text,
        ports,
    }
}

pub async fn list_containers() -> AppResult<Vec<DockerContainerInfo>> {
    let docker = connect_local_docker(DOCKER_LIST_TIMEOUT)?;
    let options = ListContainersOptions::<String> {
        all: true,
        ..Default::default()
    };

    let summaries = tokio::time::timeout(DOCKER_LIST_TIMEOUT, docker.list_containers(Some(options)))
        .await
        .map_err(|_| {
            AppError::new(
                ErrorCode::DockerUnavailable,
                "Timed out listing Docker containers",
            )
        })?
        .map_err(|err| {
            AppError::new(
                ErrorCode::DockerUnavailable,
                format!("Docker daemon unavailable: {err}"),
            )
        })?;

    let mut containers: Vec<DockerContainerInfo> = summaries
        .into_iter()
        .map(map_container_summary)
        .collect();

    containers.sort_by(|a, b| {
        let a_running = a.state == DockerContainerState::Running;
        let b_running = b.state == DockerContainerState::Running;
        b_running
            .cmp(&a_running)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    Ok(containers)
}

pub async fn container_action(container_id: &str, action: DockerAction) -> AppResult<()> {
    let trimmed_id = container_id.trim();
    if trimmed_id.is_empty() {
        return Err(AppError::invalid_input("Container ID must not be empty"));
    }

    let docker = connect_local_docker(DOCKER_ACTION_TIMEOUT)?;

    let fut = async {
        match action {
            DockerAction::Start => {
                docker
                    .start_container(trimmed_id, None::<StartContainerOptions<String>>)
                    .await
            }
            DockerAction::Stop => {
                docker
                    .stop_container(trimmed_id, Some(StopContainerOptions { t: 8 }))
                    .await
            }
            DockerAction::Restart => {
                docker
                    .restart_container(trimmed_id, Some(RestartContainerOptions { t: 8 }))
                    .await
            }
        }
    };

    tokio::time::timeout(DOCKER_ACTION_TIMEOUT, fut)
        .await
        .map_err(|_| {
            AppError::new(
                ErrorCode::DockerUnavailable,
                format!("Timed out executing Docker {action:?} on '{trimmed_id}'"),
            )
        })?
        .map_err(|err| {
            AppError::new(
                ErrorCode::DockerUnavailable,
                format!("Docker action failed for '{trimmed_id}': {err}"),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_default_and_local_endpoints() {
        assert_eq!(
            resolve_local_docker_endpoint(None),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("   ")),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("npipe:////./pipe/docker_engine")),
            LocalDockerEndpoint::NamedPipe(r"\\.\pipe\docker_engine".to_string())
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("npipe://./pipe/dockerDesktopLinuxEngine")),
            LocalDockerEndpoint::NamedPipe(r"\\.\pipe\dockerDesktopLinuxEngine".to_string())
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("tcp://127.0.0.1:2375")),
            LocalDockerEndpoint::Http("http://127.0.0.1:2375".to_string())
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("http://localhost:2375/")),
            LocalDockerEndpoint::Http("http://localhost:2375".to_string())
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("tcp://[::1]:2375")),
            LocalDockerEndpoint::Http("http://[::1]:2375".to_string())
        );
    }

    #[test]
    fn ignores_remote_docker_host() {
        assert_eq!(
            resolve_local_docker_endpoint(Some("tcp://192.168.1.50:2375")),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("tcp://prod.example.com:2376")),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("ssh://user@remote-host")),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("https://127.0.0.1:2376")),
            LocalDockerEndpoint::DefaultPipe
        );
        assert_eq!(
            resolve_local_docker_endpoint(Some("npipe:////remote-server/pipe/docker_engine")),
            LocalDockerEndpoint::DefaultPipe
        );
    }

    #[test]
    fn maps_container_port_bindings() {
        let published = Port {
            ip: Some("0.0.0.0".to_string()),
            private_port: 5432,
            public_port: Some(5432),
            typ: Some(PortTypeEnum::TCP),
        };
        let mapped = map_port_binding(&published).expect("published port should map");
        assert_eq!(mapped.host_ip.as_deref(), Some("0.0.0.0"));
        assert_eq!(mapped.host_port, 5432);
        assert_eq!(mapped.container_port, 5432);
        assert_eq!(mapped.protocol, PortProtocol::Tcp);

        let unpublished = Port {
            ip: None,
            private_port: 80,
            public_port: None,
            typ: Some(PortTypeEnum::TCP),
        };
        assert!(map_port_binding(&unpublished).is_none());
    }
}
