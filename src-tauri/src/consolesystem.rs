//! Console system (Settings › System › Console System): the launcher stays
//! the face of the PC and Windows stays hidden underneath. The scripts and
//! the step-by-step ship inside the launcher, so anyone who downloads it
//! has them in this tab — no loose files to keep. This module only reads
//! the state the scripts left on disk and, when the user presses an
//! option, writes the embedded script out and runs it hidden, waiting
//! for its result: the confirmation happens in the launcher with the
//! controller, the script asks for no typing and no click, and its
//! result (done, error, next step) comes back into the launcher, and
//! nothing watches in the background, nothing polls, and while a game runs this screen is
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
/// hidden run and the emergency shortcut have real files to point at.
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

/// Run one script hidden and wait for it. The user already confirmed in
/// the launcher with the controller, so the script asks for nothing: no
/// typing, no Enter, no click, and no blue window left waiting. It
/// writes its result (status/mensagem/proximo, in Portuguese) to a JSON
/// file this reads back; an error comes back the same way. The only
/// window that can appear is the Windows administrator permission,
/// confirmable with the controller — and on a PC where that prompt is
/// turned off, nothing appears at all. `sem_ponto` is the controller
/// choice to carry on without a new restore point after the install
/// script reported it could not create one (status "sem-ponto").
pub fn run(action: &str, sem_ponto: bool) -> Result<Value, String> {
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
    let result_file = std::env::temp_dir().join(format!(
        "console-system-{action}-{}.json",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&result_file);
    let mut args: Vec<String> = [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        &path.to_string_lossy(),
        "-Resultado",
        &result_file.to_string_lossy(),
    ]
    .iter()
    .map(|a| a.to_string())
    .collect();
    if sem_ponto && action == "install" {
        args.push("-SemPontoNovo".into());
    }
    let output = run_hidden(&args)?;
    let reported = std::fs::read_to_string(&result_file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let _ = std::fs::remove_file(&result_file);
    if let Some(result) = reported {
        return Ok(result);
    }
    // No result file: PowerShell itself failed before the script could
    // report (for example the administrator permission was refused).
    let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Ok(json!({
        "status": "erro",
        "mensagem": if detail.is_empty() {
            "O script nao conseguiu rodar. Se o Windows pediu permissao de administrador, ela precisa ser confirmada.".to_string()
        } else {
            format!("O script nao conseguiu rodar: {detail}")
        },
        "proximo": "Nada foi mexido. Tenta de novo aqui na aba.",
    }))
}

/// A restore point on its own, without touching anything else. Creating
/// one needs administrator permission, so Windows may ask first (UAC,
/// confirmable with the controller; nothing appears where that prompt
/// is turned off). Hidden, waited on, and the result reported back.
fn restore_point() -> Result<Value, String> {
    let inner = "try { Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue;                  Checkpoint-Computer -Description 'Sistema Console'                  -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop; exit 0 }                  catch { exit 1 }";
    let outer = format!(
        "$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru          -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-Command','{}';          exit $p.ExitCode",
        inner.replace('\'', "''")
    );
    let output = run_hidden(&[
        "-NoProfile".into(),
        "-ExecutionPolicy".into(),
        "Bypass".into(),
        "-WindowStyle".into(),
        "Hidden".into(),
        "-Command".into(),
        outer,
    ])?;
    if output.status.success() {
        Ok(json!({
            "status": "ok",
            "mensagem": "Ponto de restauracao criado, sem mudar mais nada.",
            "proximo": "Nada mais a fazer.",
        }))
    } else {
        Ok(json!({
            "status": "erro",
            "mensagem": "Nao consegui criar o ponto de restauracao. Motivo comum: ja foi criado um nas ultimas 24 horas, ou a Protecao do Sistema esta desligada para o disco C:.",
            "proximo": "Nada foi mexido. Tenta de novo outro dia, ou confere a Protecao do Sistema no Windows.",
        }))
    }
}

/// PowerShell with no window at all, waited on until it finishes. Only
/// runs while the user pressed an option in this tab; while a game runs
/// this screen is not reachable, so it costs nothing while playing.
fn run_hidden(args: &[String]) -> Result<std::process::Output, String> {
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output()
        .map_err(|e| format!("Could not start PowerShell: {e}"))
}
