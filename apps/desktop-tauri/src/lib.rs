//! TalkByte Ultra Leve: lógica pura da versão Tauri (testável sem janela). O app está em `app.rs`.
//! Paridade com `scripts/desktop/main.mjs` (Electron): credencial efêmera, navegação só para a origem loopback,
//! mensagens de recuperação e título da janela.

pub mod app;

use serde_json::json;
use std::path::Path;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// 32 bytes do CSPRNG do sistema em hexadecimal minúsculo (64 caracteres), o mesmo formato de `startDesktop`.
pub fn new_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn valid_key(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Primeira linha de stdin do sidecar. A chave nunca vai em argv nem no ambiente.
pub fn startup_line(root: &Path, key: &str) -> Option<String> {
    let root = root.to_str()?;
    Some(json!({ "root": root, "key": key }).to_string())
}

/// Só `http://127.0.0.1:<porta>` sem caminho: é a única origem que a janela pode abrir.
pub fn valid_origin(origin: &str) -> bool {
    let Some(port) = origin.strip_prefix("http://127.0.0.1:") else { return false };
    !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u32>().is_ok_and(|p| (1..=65535).contains(&p))
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Event {
    Ready(String),
    Busy,
    Unavailable,
    Closed,
    CloseError,
}

/// Interpreta uma linha de stdout do sidecar. Linhas desconhecidas ou com origem inválida são ignoradas.
pub fn parse_event(line: &str) -> Option<Event> {
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    match value.get("state")?.as_str()? {
        "ready" => {
            let origin = value.get("origin")?.as_str()?;
            valid_origin(origin).then(|| Event::Ready(origin.to_string()))
        }
        "busy" => Some(Event::Busy),
        "unavailable" => Some(Event::Unavailable),
        "closed" => Some(Event::Closed),
        "close-error" => Some(Event::CloseError),
        _ => None,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Nav {
    /// Página do servidor local (origem exata).
    Local,
    /// Página interna do aplicativo (abertura e erros), servida pelo protocolo do Tauri.
    Internal,
    /// Link `tb-action:<nome>` das páginas internas.
    Action(String),
    Deny,
}

/// Equivalente a `local(url)` + `will-navigate` do Electron: `origin + '/'` como prefixo, e nada além disso.
pub fn classify(url: &str, origin: Option<&str>) -> Nav {
    if let Some(origin) = origin {
        if url.strip_prefix(origin).is_some_and(|rest| rest.starts_with('/')) {
            return Nav::Local;
        }
    }
    if let Some(name) = url.strip_prefix("tb-action:") {
        return Nav::Action(name.to_string());
    }
    for base in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] {
        if url.strip_prefix(base).is_some_and(|rest| rest.starts_with('/') || rest.is_empty()) {
            return Nav::Internal;
        }
    }
    Nav::Deny
}

/// Mesma regra de `page-title-updated`: remove o sufixo do servidor e acrescenta o nome do aplicativo.
pub fn window_title(page: &str, base: &str) -> String {
    format!("{} · {base}", page.strip_suffix(" · TalkByte").unwrap_or(page))
}

pub const ERROR_CODES: [&str; 7] = ["busy", "unavailable", "startup", "screen", "lost", "slow", "close"];

/// Caminho relativo da página interna de erro; códigos desconhecidos viram `screen`.
pub fn error_path(code: &str) -> String {
    let code = if ERROR_CODES.contains(&code) { code } else { "screen" };
    format!("error.html?code={code}&v={VERSION}")
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Action {
    Close,
    Restart,
    Wait,
    Kill,
}

pub fn parse_action(name: &str) -> Option<Action> {
    match name {
        "close" => Some(Action::Close),
        "restart" => Some(Action::Restart),
        "wait" => Some(Action::Wait),
        "kill" => Some(Action::Kill),
        _ => None,
    }
}

/// Ambiente mínimo do sidecar: nada de NODE_OPTIONS, proxies ou variáveis de depuração do usuário.
pub const SIDECAR_ENV: [&str; 8] = ["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "SystemRoot", "LANG", "XDG_CONFIG_HOME"];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_is_64_hex_and_unique() {
        let a = new_key().unwrap();
        let b = new_key().unwrap();
        assert!(valid_key(&a));
        assert_ne!(a, b);
        assert!(!valid_key(&a[1..]));
        assert!(!valid_key(&a.to_uppercase()));
        assert!(!valid_key(&format!("{}g", &a[1..])));
    }

    #[test]
    fn startup_line_carries_key_only_as_json() {
        let key = new_key().unwrap();
        let line = startup_line(Path::new("/home/a b/.config"), &key).unwrap();
        assert!(!line.contains('\n'));
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["root"], "/home/a b/.config");
        assert_eq!(value["key"], key);
    }

    #[test]
    fn origin_must_be_loopback_with_port() {
        assert!(valid_origin("http://127.0.0.1:43211"));
        for bad in ["http://127.0.0.1", "http://127.0.0.1:", "http://127.0.0.1:0", "http://127.0.0.1:70000", "http://127.0.0.1:80/x",
            "https://127.0.0.1:80", "http://localhost:80", "http://127.0.0.1.evil.test:80", "http://0.0.0.0:80", "http://127.0.0.1:8a"] {
            assert!(!valid_origin(bad), "{bad}");
        }
    }

    #[test]
    fn events_parse_and_reject_noise() {
        assert_eq!(parse_event(r#"{"state":"ready","origin":"http://127.0.0.1:5000"}"#), Some(Event::Ready("http://127.0.0.1:5000".into())));
        assert_eq!(parse_event(r#"{"state":"ready","origin":"http://evil.test"}"#), None);
        assert_eq!(parse_event(r#"{"state":"ready"}"#), None);
        assert_eq!(parse_event(r#"{"state":"busy"}"#), Some(Event::Busy));
        assert_eq!(parse_event(r#"{"state":"unavailable"}"#), Some(Event::Unavailable));
        assert_eq!(parse_event(r#"{"state":"closed"}"#), Some(Event::Closed));
        assert_eq!(parse_event(r#"{"state":"close-error"}"#), Some(Event::CloseError));
        assert_eq!(parse_event("log solto"), None);
        assert_eq!(parse_event(r#"{"state":"outro"}"#), None);
    }

    #[test]
    fn navigation_is_local_only() {
        let o = Some("http://127.0.0.1:5000");
        assert_eq!(classify("http://127.0.0.1:5000/", o), Nav::Local);
        assert_eq!(classify("http://127.0.0.1:5000/login?x=1", o), Nav::Local);
        assert_eq!(classify("http://127.0.0.1:5000", o), Nav::Deny);
        assert_eq!(classify("http://127.0.0.1:50001/", o), Nav::Deny);
        assert_eq!(classify("http://127.0.0.1:5000.evil.test/", o), Nav::Deny);
        assert_eq!(classify("http://127.0.0.1:5000@evil.test/", o), Nav::Deny);
        assert_eq!(classify("https://example.com/", o), Nav::Deny);
        assert_eq!(classify("file:///etc/passwd", o), Nav::Deny);
        assert_eq!(classify("data:text/html,x", o), Nav::Deny);
        assert_eq!(classify("http://127.0.0.1:5000/", None), Nav::Deny);
        assert_eq!(classify("tauri://localhost/index.html", None), Nav::Internal);
        assert_eq!(classify("tauri://localhost.evil.test/", None), Nav::Deny);
        assert_eq!(classify("tb-action:close", None), Nav::Action("close".into()));
    }

    #[test]
    fn title_and_error_path() {
        assert_eq!(window_title("Canais · TalkByte", "TalkByte Ultra · 1"), "Canais · TalkByte Ultra · 1");
        assert_eq!(window_title("Iniciando", "X"), "Iniciando · X");
        assert!(error_path("lost").starts_with("error.html?code=lost&v="));
        assert!(error_path("x&y=1").starts_with("error.html?code=screen&"));
    }

    #[test]
    fn actions() {
        assert_eq!(parse_action("restart"), Some(Action::Restart));
        assert_eq!(parse_action("rm"), None);
    }
}
