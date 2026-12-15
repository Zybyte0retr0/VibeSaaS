//! Processo principal da versão Tauri. Espelha scripts/desktop/main.mjs: janela única, servidor local como
//! processo filho (Node), credencial efêmera própria, recuperação sem reenviar nada e fechamento do banco.

use crate::{classify, error_path, new_key, parse_action, parse_event, startup_line, window_title, Action, Event, Nav, SIDECAR_ENV, VERSION};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::webview::NewWindowResponse;
use tauri::window::Color;
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

const ENTER_PATH: &str = "/__desktop/enter";
const STARTUP: Duration = Duration::from_secs(45);
const LOAD: Duration = Duration::from_secs(15);
const CLOSE: Duration = Duration::from_secs(12);
const BASE_TITLE: &str = concat!("TalkByte Ultra · ", env!("CARGO_PKG_VERSION"));
// Paridade com o menu padrão do Electron: recarregar com F5/Ctrl+R; sem menu de contexto (o Electron não mostra um).
const INIT_SCRIPT: &str = "addEventListener('keydown',e=>{if(e.key==='F5'||(e.ctrlKey&&!e.altKey&&e.key.toLowerCase()==='r')){e.preventDefault();location.reload()}},true);addEventListener('contextmenu',e=>e.preventDefault(),true);";

#[derive(Default)]
struct Status {
    origin: Option<String>,
    key: String,
    failure: Option<&'static str>,
    ready_seen: bool,
    closed: bool,
    close_error: bool,
    exited: bool,
    loaded: bool,
    dialog: bool,
    action: Option<Action>,
    quitting: bool,
    recovering: bool,
}

struct Shared {
    status: Mutex<Status>,
    cv: Condvar,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    lock: Mutex<Option<File>>,
    profile: PathBuf,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, Status> {
        self.status.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn update(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.state());
        self.cv.notify_all();
    }
    /// Espera até `done` ou o prazo. Devolve true se a condição foi atendida.
    fn wait(&self, limit: Duration, done: impl Fn(&Status) -> bool) -> bool {
        let guard = self.state();
        let (guard, _) = self.cv.wait_timeout_while(guard, limit, |s| !done(s)).unwrap_or_else(|e| e.into_inner());
        done(&guard)
    }
    fn local(&self) -> Option<String> {
        self.state().origin.clone()
    }
}

fn spawn_sidecar(shared: &Arc<Shared>, root: &std::path::Path) -> Result<(), &'static str> {
    let exe = std::env::current_exe().map_err(|_| "unavailable")?;
    let dir = exe.parent().ok_or("unavailable")?;
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    let entry = dir.join("app").join("dist/apps/web/src/desktop-sidecar.js");
    let key = new_key().map_err(|_| "unavailable")?;
    let line = startup_line(root, &key).ok_or("unavailable")?;
    let mut command = Command::new(node);
    command.arg(entry).env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    for name in SIDECAR_ENV {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|_| "unavailable")?;
    let mut stdin = child.stdin.take().ok_or("unavailable")?;
    let stdout = child.stdout.take().ok_or("unavailable")?;
    writeln!(stdin, "{line}").and_then(|_| stdin.flush()).map_err(|_| "unavailable")?;
    shared.update(|s| s.key = key);
    *shared.stdin.lock().unwrap_or_else(|e| e.into_inner()) = Some(stdin);
    *shared.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
    let reader = shared.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            match parse_event(&line) {
                Some(Event::Ready(origin)) => reader.update(|s| { s.origin = Some(origin); s.ready_seen = true; }),
                Some(Event::Busy) => reader.update(|s| s.failure = Some("busy")),
                Some(Event::Unavailable) => reader.update(|s| s.failure = Some("unavailable")),
                Some(Event::Closed) => reader.update(|s| s.closed = true),
                Some(Event::CloseError) => reader.update(|s| s.close_error = true),
                None => {}
            }
        }
        reader.update(|s| s.exited = true);
    });
    Ok(())
}

fn show_page(window: &WebviewWindow, shared: &Shared, relative: &str) {
    shared.update(|s| s.dialog = true);
    if let Ok(mut url) = window.url() {
        // A URL atual pode ser a do servidor local; o protocolo interno é o do splash inicial.
        if url.scheme() != "tauri" && url.host_str() != Some("tauri.localhost") {
            url = Url::parse(if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" }).unwrap_or(url);
        }
        if let Ok(target) = url.join(relative) {
            let _ = window.navigate(target);
        }
    }
    let _ = window.show();
    let _ = window.set_focus();
}

fn recover(window: WebviewWindow, shared: Arc<Shared>, code: &'static str) {
    {
        let mut s = shared.state();
        if s.quitting || s.recovering {
            return;
        }
        s.recovering = true;
    }
    show_page(&window, &shared, &error_path(code));
    shared.wait(Duration::from_secs(u64::MAX / 4), |s| matches!(s.action, Some(Action::Close | Action::Restart)));
    let restart = shared.state().action == Some(Action::Restart);
    shutdown(window, shared, restart);
}

fn shutdown(window: WebviewWindow, shared: Arc<Shared>, mut restart: bool) {
    {
        let mut s = shared.state();
        if s.quitting {
            return;
        }
        s.quitting = true;
        s.action = None;
    }
    let _ = window.hide();
    // "close" e o fim de stdin pedem o fechamento do banco; o processo filho encerra sozinho depois.
    if let Some(mut stdin) = shared.stdin.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = writeln!(stdin, "close").and_then(|_| stdin.flush());
    }
    while !shared.wait(CLOSE, |s| s.exited) {
        shared.update(|s| s.action = None);
        show_page(&window, &shared, &error_path("slow"));
        shared.wait(Duration::from_secs(u64::MAX / 4), |s| matches!(s.action, Some(Action::Wait | Action::Kill)));
        if shared.state().action == Some(Action::Kill) {
            restart = false;
            if let Some(child) = shared.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                let _ = child.kill();
            }
            break;
        }
        shared.update(|s| s.dialog = false);
        let _ = window.hide();
    }
    if let Some(mut child) = shared.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = child.wait();
    }
    let failed = {
        let s = shared.state();
        s.ready_seen && (!s.closed || s.close_error)
    };
    if failed && !restart {
        shared.update(|s| s.action = None);
        show_page(&window, &shared, &error_path("close"));
        shared.wait(Duration::from_secs(u64::MAX / 4), |s| s.action == Some(Action::Close));
    }
    // Solta a trava de instância antes de relançar.
    drop(shared.lock.lock().unwrap_or_else(|e| e.into_inner()).take());
    if restart {
        if let Ok(exe) = std::env::current_exe() {
            let _ = Command::new(exe).spawn();
        }
    }
    window.app_handle().exit(0);
}

fn boot(window: WebviewWindow, shared: Arc<Shared>, root: PathBuf) {
    if let Err(code) = spawn_sidecar(&shared, &root) {
        return recover(window, shared, code);
    }
    if !shared.wait(STARTUP, |s| s.origin.is_some() || s.failure.is_some() || s.exited) {
        return recover(window, shared, "startup");
    }
    let (origin, key, failure) = {
        let s = shared.state();
        (s.origin.clone(), s.key.clone(), s.failure)
    };
    let Some(origin) = origin else { return recover(window, shared, failure.unwrap_or("unavailable")) };
    let _ = window.set_title(&format!("Carregando a interface · {BASE_TITLE}"));
    // A chave segue só na primeira navegação (GET na rota de troca, que grava o cookie HttpOnly e responde 200).
    let Ok(url) = Url::parse(&format!("{origin}/__desktop/enter?k={key}")) else { return recover(window, shared, "screen") };
    let _ = window.navigate(url);
    if !shared.wait(LOAD, |s| s.loaded) {
        return recover(window, shared, "screen");
    }
    shared.wait(Duration::from_secs(u64::MAX / 4), |s| s.exited);
    if !shared.state().quitting {
        recover(window, shared, "lost");
    }
}

/// Segunda instância: pede foco por arquivo (sem dependência extra) e sai. A trava vale para as duas plataformas.
fn single_instance(profile: &std::path::Path) -> Option<File> {
    fs::create_dir_all(profile).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(profile, fs::Permissions::from_mode(0o700));
    }
    let lock = File::options().create(true).truncate(false).write(true).open(profile.join("ultra.lock")).ok()?;
    if lock.try_lock().is_ok() {
        let _ = fs::remove_file(profile.join("ultra.focus"));
        Some(lock)
    } else {
        let _ = File::create(profile.join("ultra.focus"));
        None
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let root = app.path().config_dir().map_err(|e| e.to_string())?;
            let profile = root.join("TalkByte");
            let Some(lock) = single_instance(&profile) else { std::process::exit(0) };
            let shared = Arc::new(Shared {
                status: Mutex::new(Status::default()), cv: Condvar::new(), stdin: Mutex::new(None),
                child: Mutex::new(None), lock: Mutex::new(Some(lock)), profile: profile.clone(),
            });
            app.manage(shared.clone());
            let nav = shared.clone();
            let load = shared.clone();
            let window_for_load: Arc<OnceLock<WebviewWindow>> = Arc::new(OnceLock::new());
            let window_slot = window_for_load.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(BASE_TITLE).inner_size(1180.0, 800.0).min_inner_size(400.0, 500.0)
                .background_color(Color(9, 9, 11, 255)).incognito(true).zoom_hotkeys_enabled(true)
                .initialization_script(INIT_SCRIPT)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_navigation(move |url| match classify(url.as_str(), nav.local().as_deref()) {
                    Nav::Local | Nav::Internal => true,
                    Nav::Action(name) => {
                        // Só vale enquanto uma página de aviso está na tela; um link do servidor não fecha o app.
                        if let Some(action) = parse_action(&name) {
                            if nav.state().dialog { nav.update(|s| s.action = Some(action)); }
                        }
                        false
                    }
                    Nav::Deny => false,
                })
                .on_document_title_changed(|window, title| { let _ = window.set_title(&window_title(&title, BASE_TITLE)); })
                .on_page_load(move |_, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                        if let Some(origin) = load.local() {
                            if classify(payload.url().as_str(), Some(&origin)) == Nav::Local {
                                if payload.url().path() == ENTER_PATH {
                                    // O cookie da chave já foi gravado quando a página de troca termina de carregar;
                                    // só então abrimos a raiz (um redirecionamento 303 corria contra o cookie).
                                    if let (Some(w), Ok(root)) = (window_for_load.get(), Url::parse(&format!("{origin}/"))) {
                                        let w: WebviewWindow = w.clone();
                                        thread::spawn(move || { let _ = w.navigate(root); });
                                    }
                                } else {
                                    load.update(|s| s.loaded = true);
                                }
                            }
                        }
                    }
                })
                .build()?;
            let _ = window_slot.set(window.clone());
            #[cfg(target_os = "linux")]
            {
                let (w, s) = (window.clone(), shared.clone());
                window.with_webview(move |view| {
                    use webkit2gtk::WebViewExt;
                    view.inner().connect_web_process_terminated(move |_, _| {
                        let (w, s) = (w.clone(), s.clone());
                        thread::spawn(move || recover(w, s, "screen"));
                    });
                })?;
            }
            let focus = (window.clone(), shared.clone());
            thread::spawn(move || loop {
                thread::sleep(Duration::from_secs(1));
                let (w, s) = &focus;
                let file = s.profile.join("ultra.focus");
                if file.exists() {
                    let _ = fs::remove_file(file);
                    let state = s.state();
                    if !state.quitting && !state.recovering {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
            });
            thread::spawn(move || boot(window, shared, root));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let (Some(shared), Some(w)) = (window.try_state::<Arc<Shared>>(), window.app_handle().get_webview_window("main")) {
                    let shared = shared.inner().clone();
                    thread::spawn(move || shutdown(w, shared, false));
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("falha ao iniciar a janela");
    app.run(|handle, event| {
        // Sair por outro caminho (menu, sistema) também passa pelo fechamento do banco.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
            if let (Some(shared), Some(w)) = (handle.try_state::<Arc<Shared>>(), handle.get_webview_window("main")) {
                let shared = shared.inner().clone();
                thread::spawn(move || shutdown(w, shared, false));
            }
        }
    });
    let _ = VERSION;
}
