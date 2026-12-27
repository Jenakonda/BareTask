const NODE_KNOWN_TOOLS: &[&str] = &[
    "vite",
    "next",
    "nuxt",
    "webpack",
    "esbuild",
    "tsx",
    "ts-node",
    "jest",
    "vitest",
    "eslint",
    "tsc",
    "nodemon",
    "nest",
    "astro",
    "storybook",
];

const DOTNET_SUBCOMMANDS: &[&str] = &[
    "run", "watch", "test", "build", "publish", "restore", "ef", "tool", "clean", "pack",
];

const CARGO_SUBCOMMANDS: &[&str] = &[
    "build", "test", "run", "check", "watch", "clippy", "doc", "bench", "fmt", "nextest",
    "tauri", "install", "update", "clean", "publish",
];

const GO_SUBCOMMANDS: &[&str] = &[
    "run", "build", "test", "mod", "vet", "generate", "install", "work", "fmt", "get",
];

fn normalize_path_str(p: &str) -> String {
    p.trim()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn is_drive_root(p: &str) -> bool {
    let trimmed = p.trim().trim_start_matches(r"\\?\");
    if trimmed == "/" || trimmed == "\\" {
        return true;
    }
    let bytes = trimmed.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && trimmed[2..].chars().all(|c| c == '\\' || c == '/')
}

fn extract_meaningful_dir_with_home(
    cwd: Option<&str>,
    user_profile: Option<&str>,
) -> Option<String> {
    let raw = cwd?.trim();
    if raw.is_empty() || is_drive_root(raw) {
        return None;
    }
    if let Some(profile) = user_profile {
        if !profile.trim().is_empty() && normalize_path_str(raw) == normalize_path_str(profile) {
            return None;
        }
    }
    let cleaned = raw
        .trim_start_matches(r"\\?\")
        .trim_end_matches(['\\', '/']);
    if cleaned.is_empty() || is_drive_root(cleaned) {
        return None;
    }
    let base = cleaned
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .trim();
    if base.is_empty() {
        None
    } else {
        Some(base.to_string())
    }
}

fn split_args(cmdline: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut chars = cmdline.chars().peekable();

    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }
        let mut token = String::new();
        while let Some(&ch) = chars.peek() {
            if ch.is_whitespace() {
                break;
            }
            if ch == '"' || ch == '\'' {
                let q = ch;
                chars.next();
                for inner in chars.by_ref() {
                    if inner == q {
                        break;
                    }
                    token.push(inner);
                }
            } else {
                token.push(ch);
                chars.next();
            }
        }
        if !token.is_empty() {
            args.push(token);
        }
    }

    args
}

fn basename(path: &str) -> &str {
    path.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
}

fn strip_known_js_ext(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    for ext in [".js", ".mjs", ".cjs", ".ts", ".cmd", ".exe"] {
        if lower.ends_with(ext) {
            return &name[..name.len() - ext.len()];
        }
    }
    name
}

fn looks_like_runtime_argv0(arg: &str, expected_exe: &str) -> bool {
    let base = basename(arg).to_ascii_lowercase();
    let expected_lower = expected_exe.to_ascii_lowercase();
    let expected_stem = expected_lower.strip_suffix(".exe").unwrap_or(&expected_lower);
    base == expected_lower || base == expected_stem
}

fn args_after_exe<'a>(args: &'a [String], exe_name: &str) -> &'a [String] {
    if let Some(first) = args.first() {
        if looks_like_runtime_argv0(first, exe_name) {
            return &args[1..];
        }
    }
    args
}

fn format_runtime_label(
    runtime: &str,
    dir: Option<&str>,
    target: Option<&str>,
    fallback_name: &str,
) -> String {
    match (dir, target) {
        (Some(d), Some(t)) => format!("{runtime} · {d} ({t})"),
        (None, Some(t)) => format!("{runtime} · {t}"),
        (Some(d), None) => format!("{runtime} · {d}"),
        (None, None) => fallback_name.to_string(),
    }
}

fn detect_node_target(args: &[String]) -> Option<String> {
    // Pass 1: look for known dev tools anywhere in non-flag args (basename or path segment).
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let base = basename(arg);
        let stem = strip_known_js_ext(base).to_ascii_lowercase();
        if let Some(&tool) = NODE_KNOWN_TOOLS.iter().find(|&&t| t == stem) {
            return Some(tool.to_string());
        }
        // Also check parent segments like `node_modules/vite/bin/vite.js` or `.../next/dist/bin/next`
        for seg in arg.split(['\\', '/']) {
            let seg_lower = seg.to_ascii_lowercase();
            if let Some(&tool) = NODE_KNOWN_TOOLS.iter().find(|&&t| t == seg_lower) {
                return Some(tool.to_string());
            }
        }
    }

    // Pass 2: basename of the first .js/.mjs/.cjs/.ts argument.
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let lower = arg.to_ascii_lowercase();
        if lower.ends_with(".js")
            || lower.ends_with(".mjs")
            || lower.ends_with(".cjs")
            || lower.ends_with(".ts")
        {
            let base = basename(arg);
            if !base.is_empty() {
                return Some(base.to_string());
            }
        }
    }

    None
}

fn detect_python_target(args: &[String]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-m" {
            if let Some(module) = args.get(i + 1) {
                if !module.is_empty() {
                    return Some(module.clone());
                }
            }
        }
        i += 1;
    }

    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        if arg.to_ascii_lowercase().ends_with(".py") {
            let base = basename(arg);
            if !base.is_empty() {
                return Some(base.to_string());
            }
        }
    }

    None
}

fn detect_java_target(args: &[String]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "-jar" {
            if let Some(jar_path) = args.get(i + 1) {
                let base = basename(jar_path);
                if !base.is_empty() {
                    return Some(base.to_string());
                }
            }
            return None;
        }
        i += 1;
    }

    // Fallback: find main class (skipping flags and known value-taking flags).
    let value_flags = [
        "-cp",
        "-classpath",
        "--class-path",
        "-p",
        "--module-path",
        "--upgrade-module-path",
        "--add-modules",
        "--add-opens",
        "--add-exports",
        "--patch-module",
        "-m",
        "--module",
    ];
    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if arg == "-m" || arg == "--module" {
            if let Some(m) = args.get(idx + 1) {
                return Some(m.clone());
            }
            return None;
        }
        if value_flags.contains(&arg.as_str()) {
            idx += 2;
            continue;
        }
        if arg.starts_with('-') {
            idx += 1;
            continue;
        }
        if !arg.is_empty() {
            return Some(arg.clone());
        }
        idx += 1;
    }

    None
}

fn detect_dotnet_target(args: &[String]) -> Option<String> {
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        if arg.to_ascii_lowercase().ends_with(".dll") {
            let base = basename(arg);
            if !base.is_empty() {
                return Some(base.to_string());
            }
        }
    }

    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let lower = arg.to_ascii_lowercase();
        if let Some(&sub) = DOTNET_SUBCOMMANDS.iter().find(|&&s| s == lower) {
            return Some(sub.to_string());
        }
    }

    None
}

fn detect_cargo_target(args: &[String]) -> Option<String> {
    for arg in args {
        if arg.starts_with('-') || arg.starts_with('+') {
            continue;
        }
        let lower = arg.to_ascii_lowercase();
        if let Some(&sub) = CARGO_SUBCOMMANDS.iter().find(|&&s| s == lower) {
            return Some(sub.to_string());
        }
        return Some(arg.clone());
    }
    None
}

fn detect_go_target(args: &[String]) -> Option<String> {
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let lower = arg.to_ascii_lowercase();
        if let Some(&sub) = GO_SUBCOMMANDS.iter().find(|&&s| s == lower) {
            return Some(sub.to_string());
        }
        if lower.ends_with(".go") {
            return Some(basename(arg).to_string());
        }
        return Some(arg.clone());
    }
    None
}

fn detect_ruby_target(args: &[String]) -> Option<String> {
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        if arg.to_ascii_lowercase().ends_with(".rb") {
            return Some(basename(arg).to_string());
        }
        let base = basename(arg);
        if !base.is_empty() {
            return Some(base.to_string());
        }
    }
    None
}

fn compute_display_label_internal(
    name: &str,
    redacted_cmdline: Option<&str>,
    cwd: Option<&str>,
    user_profile: Option<&str>,
) -> String {
    let lower = name.trim().to_ascii_lowercase();
    let dir = extract_meaningful_dir_with_home(cwd, user_profile);
    let parsed_args = redacted_cmdline.map(split_args).unwrap_or_default();
    let args = args_after_exe(&parsed_args, name);

    match lower.as_str() {
        "node.exe" | "bun.exe" | "deno.exe" => {
            let runtime = lower.strip_suffix(".exe").unwrap_or(&lower);
            let target = detect_node_target(args);
            format_runtime_label(runtime, dir.as_deref(), target.as_deref(), name)
        }
        "python.exe" | "python3.exe" => {
            let target = detect_python_target(args);
            format_runtime_label("python", dir.as_deref(), target.as_deref(), name)
        }
        "java.exe" | "javaw.exe" => {
            if let Some(target) = detect_java_target(args) {
                format!("java · {target}")
            } else {
                name.to_string()
            }
        }
        "dotnet.exe" => {
            let target = detect_dotnet_target(args);
            format_runtime_label("dotnet", dir.as_deref(), target.as_deref(), name)
        }
        "cargo.exe" => {
            let target = detect_cargo_target(args);
            format_runtime_label("cargo", dir.as_deref(), target.as_deref(), name)
        }
        "go.exe" => {
            let target = detect_go_target(args);
            format_runtime_label("go", dir.as_deref(), target.as_deref(), name)
        }
        "ruby.exe" => {
            let target = detect_ruby_target(args);
            format_runtime_label("ruby", dir.as_deref(), target.as_deref(), name)
        }
        "pwsh.exe" | "powershell.exe" | "cmd.exe" => {
            let shell = lower.strip_suffix(".exe").unwrap_or(&lower);
            if let Some(d) = dir {
                format!("{shell} · {d}")
            } else {
                name.to_string()
            }
        }
        _ => name.to_string(),
    }
}

/// Computes a normalized developer-friendly display label from an already-redacted `cmdline` and `cwd`.
pub fn compute_display_label(
    name: &str,
    redacted_cmdline: Option<&str>,
    cwd: Option<&str>,
) -> String {
    let profile = std::env::var("USERPROFILE").ok();
    compute_display_label_internal(name, redacted_cmdline, cwd, profile.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::redact;

    const TEST_HOME: Option<&str> = Some(r"C:\Users\dev");

    #[test]
    fn formats_node_bun_deno_with_tools_and_scripts() {
        let label = compute_display_label_internal(
            "node.exe",
            Some(r"node.exe C:\Projects\baretask\node_modules\vite\bin\vite.js --port 1420"),
            Some(r"C:\Projects\baretask"),
            TEST_HOME,
        );
        assert_eq!(label, "node · baretask (vite)");

        let script_label = compute_display_label_internal(
            "bun.exe",
            Some(r"bun.exe run C:\Projects\api\server.ts"),
            Some(r"C:\Projects\api"),
            TEST_HOME,
        );
        assert_eq!(script_label, "bun · api (server.ts)");

        let no_cwd = compute_display_label_internal(
            "deno.exe",
            Some("deno.exe run worker.ts"),
            None,
            TEST_HOME,
        );
        assert_eq!(no_cwd, "deno · worker.ts");
    }

    #[test]
    fn formats_python_module_and_script() {
        let mod_label = compute_display_label_internal(
            "python.exe",
            Some("python.exe -m uvicorn app.main:app --reload"),
            Some(r"C:\Projects\backend"),
            TEST_HOME,
        );
        assert_eq!(mod_label, "python · backend (uvicorn)");

        let py_label = compute_display_label_internal(
            "python3.exe",
            Some(r"python3.exe C:\Projects\ml\train.py"),
            None,
            TEST_HOME,
        );
        assert_eq!(py_label, "python · train.py");
    }

    #[test]
    fn formats_java_jar_and_main_class() {
        let jar = compute_display_label_internal(
            "java.exe",
            Some(r"java.exe -Xmx512m -jar C:\srv\orders-service.jar"),
            Some(r"C:\srv"),
            TEST_HOME,
        );
        assert_eq!(jar, "java · orders-service.jar");

        let main_cls = compute_display_label_internal(
            "javaw.exe",
            Some("javaw.exe -cp lib.jar -Denv=dev com.example.Main"),
            None,
            TEST_HOME,
        );
        assert_eq!(main_cls, "java · com.example.Main");
    }

    #[test]
    fn formats_dotnet_cargo_go_ruby_and_shells() {
        let dotnet_dll = compute_display_label_internal(
            "dotnet.exe",
            Some(r"dotnet.exe C:\Projects\web\bin\Debug\WebApi.dll"),
            Some(r"C:\Projects\web"),
            TEST_HOME,
        );
        assert_eq!(dotnet_dll, "dotnet · web (WebApi.dll)");

        let dotnet_sub = compute_display_label_internal(
            "dotnet.exe",
            Some("dotnet.exe watch run"),
            Some(r"C:\Projects\web"),
            TEST_HOME,
        );
        assert_eq!(dotnet_sub, "dotnet · web (watch)");

        let cargo_lbl = compute_display_label_internal(
            "cargo.exe",
            Some("cargo.exe +nightly test --all"),
            Some(r"C:\Projects\BareTask"),
            TEST_HOME,
        );
        assert_eq!(cargo_lbl, "cargo · BareTask (test)");

        let shell_lbl = compute_display_label_internal(
            "pwsh.exe",
            Some("pwsh.exe -NoLogo"),
            Some(r"C:\Projects\BareTask"),
            TEST_HOME,
        );
        assert_eq!(shell_lbl, "pwsh · BareTask");
    }

    #[test]
    fn ignores_drive_root_and_user_profile_and_handles_missing_metadata() {
        assert_eq!(
            compute_display_label_internal("pwsh.exe", None, Some(r"C:\"), TEST_HOME),
            "pwsh.exe"
        );
        assert_eq!(
            compute_display_label_internal("pwsh.exe", None, Some(r"C:\Users\dev"), TEST_HOME),
            "pwsh.exe"
        );
        assert_eq!(
            compute_display_label_internal("node.exe", None, None, TEST_HOME),
            "node.exe"
        );
        assert_eq!(
            compute_display_label_internal("chrome.exe", Some("chrome.exe --type=renderer"), Some(r"C:\Projects\x"), TEST_HOME),
            "chrome.exe"
        );
    }

    #[test]
    fn operates_on_already_redacted_cmdline_without_leaking_secrets() {
        let raw_cmd = "python.exe -m uvicorn app:main --token ghp_supersecret123";
        let redacted = redact::redact_cmdline(raw_cmd);
        let label = compute_display_label_internal(
            "python.exe",
            Some(&redacted),
            Some(r"C:\Projects\svc"),
            TEST_HOME,
        );
        assert_eq!(label, "python · svc (uvicorn)");
        assert!(!label.contains("ghp_supersecret123"));
    }
}
