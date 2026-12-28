//! Console system (Settings › System › Console System): the launcher stays
//! the face of the PC and Windows stays hidden underneath. The scripts and
//! the step-by-step ship inside the launcher, so anyone who downloads it
//! has them in this tab — no loose files to keep. This module only reads
//! the state the scripts left on disk and, when the user presses an
//! option, writes the embedded script out and starts it: nothing watches
//! in the background, nothing polls, and while a game runs this screen is
//! not reachable, so it costs nothing while playing.
//!
//! Embedded scripts (src-tauri/console-system/, generalized from the
//! original package, same behaviour):
//!   1-Instalar-Sistema-Console.ps1  turns console mode on (restore point
//!                                   first, state saved for an exact undo)
//!   2-Abrir-Area-de-Trabalho.ps1    emergency: desktop and taskbar back
//!   3-Desfazer-Tudo.ps1             undoes everything, back to how it was
//! They are written to %USERPROFILE%\SistemaConsole\scripts\ only when an
//! option is pressed, together with their .bat launchers, so the emergency
//! shortcut the install script creates keeps working outside the launcher.
//! Installed state is the file the install script writes:
//!   %USERPROFILE%\SistemaConsole\estado-antes.json
//! (the first package used SistemaConsoleEdley; that is read too.)

use serde_json::{json, Value};
use std::path::PathBuf;

const INSTALL: &str = "1-Instalar-Sistema-Console.ps1";
const DESKTOP: &str = "2-Abrir-Area-de-Trabalho.ps1";
const UNDO: &str = "3-Desfazer-Tudo.ps1";

const SCRIPTS: [(&str, &str); 3] = [
    (INSTALL, include_str!("../console-system/1-Instalar-Sistema-Console.ps1")),
    (DESKTOP, include_str!("../console-system/2-Abrir-Area-de-Trabalho.ps1")),
    (UNDO, include_str!("../console-system/3-Desfazer-Tudo.ps1")),
];

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn installed() -> bool {
    let Some(home) = home() else { return false };
    ["SistemaConsole", "SistemaConsoleEdley"]
        .iter()
        .any(|dir| home.join(dir).join("estado-antes.json").is_file())
}

pub fn status() -> Value {
    json!({
        "supported": cfg!(windows),
        "installed": installed(),
        "embedded": true,
    })
}

/// Write the embedded scripts (and their .bat launchers) out, so the
/// script window and the emergency shortcut have real files to point at.
fn extract_scripts() -> Result<PathBuf, String> {
    let dir = home()
        .ok_or_else(|| "Could not find your user folder.".to_string())?
        .join("SistemaConsole")
        .join("scripts");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the scripts folder: {e}"))?;
    for (name, body) in SCRIPTS {
        std::fs::write(dir.join(name), body)
            .map_err(|e| format!("Could not write {name}: {e}"))?;
        let bat = name.replace(".ps1", ".bat");
        let launcher = format!(
            "@echo off\r\nrem Roda o script do lado deste arquivo, sem mudar nada permanente no Windows.\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File \"%~dp0{name}\"\r\n"
        );
        std::fs::write(dir.join(bat), launcher)
            .map_err(|e| format!("Could not write the launcher for {name}: {e}"))?;
    }
    Ok(dir)
}

/// Start one script in its own visible console window, so the Windows
/// permission prompt and the script's own S/N confirmation stay in front
/// of the user. The launcher does not wait for it and keeps no watcher.
pub fn run(action: &str) -> Result<Value, String> {
    if !cfg!(windows) {
        return Err("Console System is available on Windows only.".into());
    }
    if action == "restore" {
        return restore_point();
    }
    let script = match action {
        "install" => INSTALL,
        "desktop" => DESKTOP,
        "undo" => UNDO,
        _ => return Err("Unknown console system action.".into()),
    };
    let path = extract_scripts()?.join(script);
    spawn_console(&[
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &path.to_string_lossy(),
    ])?;
    Ok(json!({ "started": true, "script": script }))
}

/// A restore point on its own, without touching anything else. Creating
/// one needs administrator permission, so Windows asks first (UAC); the
/// elevated window closes by itself when it is done.
fn restore_point() -> Result<Value, String> {
    let inner = "Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue; \
                 Checkpoint-Computer -Description 'Sistema Console' \
                 -RestorePointType 'MODIFY_SETTINGS'";
    let outer = format!(
        "Start-Process powershell.exe -Verb RunAs -ArgumentList \
         '-NoProfile','-ExecutionPolicy','Bypass','-Command','{}'",
        inner.replace('\'', "''")
    );
    spawn_console(&["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &outer])?;
    Ok(json!({ "started": true, "script": "restore" }))
}

fn spawn_console(args: &[&str]) -> Result<(), String> {
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        cmd.creation_flags(CREATE_NEW_CONSOLE);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start PowerShell: {e}"))
}
