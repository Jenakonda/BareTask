pub const REDACTED: &str = "[REDACTED]";
pub const CMDLINE_MAX_BYTES: usize = 64 * 1024;
pub const ENV_MAX_BYTES: usize = 1024 * 1024;

const SENSITIVE_ENV_KEY_TOKENS: &[&str] = &[
    "KEY",
    "TOKEN",
    "SECRET",
    "PASSWORD",
    "PASS",
    "CREDENTIAL",
    "AUTH",
    "PRIVATE",
    "COOKIE",
    "BEARER",
    "DATABASE_URL",
    "REDIS_URL",
    "MONGO_URI",
    "AMQP_URL",
    "DSN",
    "CONNECTION_STRING",
    "JWT",
    "PAT",
];

const SENSITIVE_CMDLINE_FLAGS: &[&str] = &[
    "password",
    "passwd",
    "token",
    "secret",
    "api-key",
    "apikey",
    "auth",
    "credential",
    "private-key",
    "bearer",
    "cookie",
];

const SECRET_VALUE_PREFIXES: &[&str] = &["ghp_", "github_pat_", "sk-", "AKIA", "xoxb-", "eyJ"];

pub fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub fn is_sensitive_env_key(key: &str) -> bool {
    let upper = key.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return false;
    }
    let bytes = upper.as_bytes();
    for &token in SENSITIVE_ENV_KEY_TOKENS {
        let mut search_start = 0;
        while let Some(rel_idx) = upper[search_start..].find(token) {
            let start = search_start + rel_idx;
            let end = start + token.len();
            let left_ok = start == 0 || bytes[start - 1] == b'_';
            let right_ok = end == bytes.len() || bytes[end] == b'_';
            if left_ok && right_ok {
                return true;
            }
            search_start = start + 1;
        }
    }
    false
}

pub fn has_secret_prefix(value: &str) -> bool {
    SECRET_VALUE_PREFIXES
        .iter()
        .any(|prefix| value.starts_with(prefix))
}

fn is_valid_scheme(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.')
}

/// Redacts `<scheme>://<user>:<pass>@<host>` occurrences, replacing `<pass>` with `[REDACTED]`.
pub fn redact_uri_credentials(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while let Some(rel_sep) = input[cursor..].find("://") {
        let sep_idx = cursor + rel_sep;

        // Walk backwards from `sep_idx` to find the start of the scheme.
        let before = &input[cursor..sep_idx];
        let scheme_start_rel = before
            .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.'))
            .map(|i| i + 1)
            .unwrap_or(0);
        let scheme = &before[scheme_start_rel..];

        let after_sep = sep_idx + 3;
        if !is_valid_scheme(scheme) || after_sep >= input.len() {
            out.push_str(&input[cursor..after_sep]);
            cursor = after_sep;
            continue;
        }

        // Authority ends at '/', '?', '#', whitespace, quotes, or end of string.
        let rest = &input[after_sep..];
        let auth_end_rel = rest
            .find(|c: char| {
                c == '/'
                    || c == '?'
                    || c == '#'
                    || c.is_whitespace()
                    || c == '"'
                    || c == '\''
                    || c == ')'
                    || c == ']'
                    || c == ','
            })
            .unwrap_or(rest.len());
        let authority = &rest[..auth_end_rel];

        if let Some(at_rel) = authority.rfind('@') {
            let userinfo = &authority[..at_rel];
            if let Some(colon_rel) = userinfo.find(':') {
                let user_part = &userinfo[..colon_rel];
                let pass_part = &userinfo[colon_rel + 1..];
                if !user_part.is_empty() && !pass_part.is_empty() {
                    // Copy everything up to `scheme://user:`
                    out.push_str(&input[cursor..after_sep]);
                    out.push_str(user_part);
                    out.push(':');
                    out.push_str(REDACTED);
                    out.push_str(&authority[at_rel..]);
                    cursor = after_sep + auth_end_rel;
                    continue;
                }
            }
        }

        out.push_str(&input[cursor..after_sep]);
        cursor = after_sep;
    }

    out.push_str(&input[cursor..]);
    out
}

pub fn redact_env_value(key: &str, value: &str) -> String {
    if is_sensitive_env_key(key) {
        return REDACTED.to_string();
    }
    let trimmed = value.trim();
    if has_secret_prefix(trimmed) {
        return REDACTED.to_string();
    }
    redact_uri_credentials(value)
}

pub fn redact_env_entries<I>(raw_entries: I) -> Vec<(String, String)>
where
    I: IntoIterator<Item = (String, String)>,
{
    let mut total_bytes = 0usize;
    let mut result = Vec::new();

    for (key, value) in raw_entries {
        if total_bytes >= ENV_MAX_BYTES {
            break;
        }
        let remaining = ENV_MAX_BYTES.saturating_sub(total_bytes);
        if key.len() >= remaining {
            break;
        }
        let val_budget = remaining.saturating_sub(key.len());
        let truncated_val = truncate_utf8(&value, val_budget);
        let redacted_val = redact_env_value(&key, truncated_val);
        total_bytes = total_bytes
            .saturating_add(key.len())
            .saturating_add(redacted_val.len());
        result.push((key, redacted_val));
    }

    result
}

fn is_windows_path(token: &str) -> bool {
    if token.contains('\\') {
        return true;
    }
    let bytes = token.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn is_sensitive_flag_name(flag: &str) -> bool {
    let lower = flag.to_ascii_lowercase();
    SENSITIVE_CMDLINE_FLAGS
        .iter()
        .any(|needle| lower.contains(needle))
}

#[derive(Debug, Clone)]
struct CmdToken {
    value: String,
    quote: Option<char>,
}

fn tokenize_cmdline(cmdline: &str) -> Vec<CmdToken> {
    let mut tokens = Vec::new();
    let mut chars = cmdline.chars().peekable();

    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }

        let mut value = String::new();
        let mut quote: Option<char> = None;

        if c == '"' || c == '\'' {
            let q = c;
            quote = Some(q);
            chars.next();
            for ch in chars.by_ref() {
                if ch == q {
                    break;
                }
                value.push(ch);
            }
        } else {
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
                        value.push(inner);
                    }
                } else {
                    value.push(ch);
                    chars.next();
                }
            }
        }

        tokens.push(CmdToken { value, quote });
    }

    tokens
}

fn redact_single_arg(arg: &str) -> String {
    if is_windows_path(arg) {
        return arg.to_string();
    }

    if let Some(rest) = arg.strip_prefix("--") {
        if let Some(eq_idx) = rest.find('=') {
            let flag_name = &rest[..eq_idx];
            let flag_val = &rest[eq_idx + 1..];
            if is_sensitive_flag_name(flag_name) {
                return format!("--{flag_name}={REDACTED}");
            }
            if has_secret_prefix(flag_val) {
                return format!("--{flag_name}={REDACTED}");
            }
            let uri_redacted = redact_uri_credentials(flag_val);
            if uri_redacted != flag_val {
                return format!("--{flag_name}={uri_redacted}");
            }
            return arg.to_string();
        }
    }

    if has_secret_prefix(arg) {
        return REDACTED.to_string();
    }

    redact_uri_credentials(arg)
}

pub fn redact_cmdline_args<S: AsRef<str>>(args: &[S]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut total_bytes = 0usize;
    let mut redact_next = false;

    for raw in args {
        if total_bytes >= CMDLINE_MAX_BYTES {
            break;
        }
        let arg = raw.as_ref();
        let redacted = if redact_next {
            redact_next = false;
            REDACTED.to_string()
        } else if let Some(rest) = arg.strip_prefix("--") {
            if !rest.contains('=') && is_sensitive_flag_name(rest) {
                redact_next = true;
                arg.to_string()
            } else {
                redact_single_arg(arg)
            }
        } else {
            redact_single_arg(arg)
        };

        let remaining = CMDLINE_MAX_BYTES.saturating_sub(total_bytes);
        let bounded = truncate_utf8(&redacted, remaining).to_string();
        total_bytes = total_bytes.saturating_add(bounded.len()).saturating_add(1);
        out.push(bounded);
    }

    out
}

pub fn format_cmdline_args(args: &[String]) -> String {
    let mut out = String::new();
    for (idx, arg) in args.iter().enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        if arg.is_empty() || arg.chars().any(char::is_whitespace) {
            out.push('"');
            out.push_str(arg);
            out.push('"');
        } else {
            out.push_str(arg);
        }
    }
    out
}

pub fn redact_cmdline(cmdline: &str) -> String {
    let bounded = truncate_utf8(cmdline, CMDLINE_MAX_BYTES);
    let tokens = tokenize_cmdline(bounded);
    let mut out = Vec::with_capacity(tokens.len());
    let mut redact_next = false;

    for tok in tokens {
        let redacted_val = if redact_next {
            redact_next = false;
            REDACTED.to_string()
        } else if let Some(rest) = tok.value.strip_prefix("--") {
            if !rest.contains('=') && is_sensitive_flag_name(rest) {
                redact_next = true;
                tok.value.clone()
            } else {
                redact_single_arg(&tok.value)
            }
        } else {
            redact_single_arg(&tok.value)
        };

        if let Some(q) = tok.quote {
            out.push(format!("{q}{redacted_val}{q}"));
        } else if redacted_val.chars().any(char::is_whitespace) {
            out.push(format!("\"{redacted_val}\""));
        } else {
            out.push(redacted_val);
        }
    }

    out.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_sensitive_env_keys() {
        assert_eq!(redact_env_value("API_KEY", "super-secret"), REDACTED);
        assert_eq!(redact_env_value("JWT_TOKEN", "abc.def.ghi"), REDACTED);
        assert_eq!(
            redact_env_value("DATABASE_URL", "postgres://localhost/db"),
            REDACTED
        );
        assert_eq!(
            redact_env_value("PRIMARY_DATABASE_URL", "postgres://localhost/db"),
            REDACTED
        );
        assert_eq!(redact_env_value("GITHUB_PAT", "12345"), REDACTED);
        assert_eq!(redact_env_value("REDIS_URL", "redis://localhost"), REDACTED);
        assert_eq!(redact_env_value("MONGO_URI", "mongodb://localhost"), REDACTED);
        assert_eq!(redact_env_value("AMQP_URL", "amqp://localhost"), REDACTED);
        assert_eq!(redact_env_value("SENTRY_DSN", "https://sentry.io/1"), REDACTED);
        assert_eq!(redact_env_value("DB_CONNECTION_STRING", "Server=.;"), REDACTED);
    }

    #[test]
    fn preserves_non_sensitive_env_keys_on_word_boundaries() {
        assert_eq!(redact_env_value("PATH", r"C:\Windows\System32"), r"C:\Windows\System32");
        assert_eq!(redact_env_value("BYPASS_CACHE", "true"), "true");
        assert_eq!(redact_env_value("AUTHOR", "alice"), "alice");
        assert_eq!(redact_env_value("KEYRING_DIR", r"C:\tmp"), r"C:\tmp");
    }

    #[test]
    fn redacts_sensitive_env_values_even_for_generic_keys() {
        assert_eq!(
            redact_env_value("APP_DB", "postgres://user:pass@localhost/db"),
            "postgres://user:[REDACTED]@localhost/db"
        );
        assert_eq!(redact_env_value("GH", "ghp_abc123"), REDACTED);
        assert_eq!(redact_env_value("OPENAI", "sk-1234567890"), REDACTED);
        assert_eq!(redact_env_value("AWS_ID", "AKIAIOSFODNN7EXAMPLE"), REDACTED);
        assert_eq!(redact_env_value("SLACK", "xoxb-123-456"), REDACTED);
        assert_eq!(redact_env_value("HEADER", "eyJhbGciOiJIUzI1NiJ9"), REDACTED);
        assert_eq!(redact_env_value("GH2", "github_pat_12345"), REDACTED);
    }

    #[test]
    fn redacts_cmdline_flags_uris_and_prefixes() {
        assert_eq!(
            redact_cmdline("app.exe --password=secret --host localhost"),
            "app.exe --password=[REDACTED] --host localhost"
        );
        assert_eq!(
            redact_cmdline("cli.exe --token ghp_abc123 --verbose"),
            "cli.exe --token [REDACTED] --verbose"
        );
        assert_eq!(
            redact_cmdline("node server.js postgres://admin:s3cr3t@localhost:5432/app"),
            "node server.js postgres://admin:[REDACTED]@localhost:5432/app"
        );
        assert_eq!(
            redact_cmdline("tool.exe ghp_abc123 sk-live-999"),
            "tool.exe [REDACTED] [REDACTED]"
        );
    }

    #[test]
    fn preserves_ports_and_windows_paths_in_cmdline() {
        assert_eq!(
            redact_cmdline("node.exe server.js --port 3000"),
            "node.exe server.js --port 3000"
        );
        assert_eq!(redact_cmdline("vite -p 3000"), "vite -p 3000");
        assert_eq!(
            redact_cmdline("docker -p 5432:5432 postgres"),
            "docker -p 5432:5432 postgres"
        );
        assert_eq!(
            redact_cmdline(r"node.exe C:\Projects\auth-service\app.js"),
            r"node.exe C:\Projects\auth-service\app.js"
        );
    }

    #[test]
    fn enforces_cmdline_and_env_byte_limits() {
        let huge_cmd = "a".repeat(CMDLINE_MAX_BYTES + 1024);
        let redacted_cmd = redact_cmdline(&huge_cmd);
        assert!(redacted_cmd.len() <= CMDLINE_MAX_BYTES);

        let entries: Vec<(String, String)> = (0..2000)
            .map(|i| (format!("VAR_{i}"), "x".repeat(1024)))
            .collect();
        let redacted_env = redact_env_entries(entries);
        let total: usize = redacted_env.iter().map(|(k, v)| k.len() + v.len()).sum();
        assert!(total <= ENV_MAX_BYTES);
        assert!(!redacted_env.is_empty());
    }
}
