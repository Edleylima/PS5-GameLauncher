//! "This PC" card on Home's Explore: CPU, GPU, RAM and Windows, read
//! straight from Windows (registry + DXGI + SMBIOS + a few kernel32 calls).
//! The renderer asks only while Explore is expanded, a few seconds apart,
//! so this stays a handful of cheap reads; the static parts (names, core
//! counts, totals, driver, board) are cached after the first call. Anything
//! Windows won't say is simply left out of the card.

use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use winreg::{
    enums::{HKEY_LOCAL_MACHINE, KEY_READ},
    RegKey,
};

/// The parts that don't change while the launcher runs.
#[derive(Clone, Default)]
struct Specs {
    cpu_name: String,
    cpu_cores: u32,
    cpu_threads: u32,
    cpu_mhz: u32,
    cpu_arch: String,
    cpu_cache_l2: u64,
    cpu_cache_l3: u64,
    gpu_name: String,
    gpu_vram: u64,
    gpu_shared: u64,
    gpu_driver: String,
    ram_type: String,
    ram_speed: u32,
    ram_sticks: u32,
    ram_slots: u32,
    os_name: String,
    os_version: String,
    board: String,
}

fn reg_string(key: &str, value: &str) -> String {
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(key, KEY_READ)
        .ok()
        .and_then(|k| k.get_value::<String, _>(value).ok())
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn reg_dword(key: &str, value: &str) -> u32 {
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(key, KEY_READ)
        .ok()
        .and_then(|k| k.get_value::<u32, _>(value).ok())
        .unwrap_or(0)
}

/// Physical cores and L2/L3 cache totals via GetLogicalProcessorInformation
/// (one RelationProcessorCore entry per core, one RelationCache per cache).
fn cpu_topology() -> (u32, u64, u64) {
    use windows::Win32::System::SystemInformation::{
        GetLogicalProcessorInformation, RelationCache, RelationProcessorCore,
        SYSTEM_LOGICAL_PROCESSOR_INFORMATION,
    };
    unsafe {
        let mut bytes: u32 = 0;
        let _ = GetLogicalProcessorInformation(None, &mut bytes);
        if bytes == 0 {
            return (0, 0, 0);
        }
        let count =
            (bytes as usize).div_ceil(std::mem::size_of::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION>());
        let mut buf = vec![SYSTEM_LOGICAL_PROCESSOR_INFORMATION::default(); count];
        if GetLogicalProcessorInformation(Some(buf.as_mut_ptr()), &mut bytes).is_err() {
            return (0, 0, 0);
        }
        let (mut cores, mut l2, mut l3) = (0u32, 0u64, 0u64);
        for i in &buf {
            if i.Relationship == RelationProcessorCore {
                cores += 1;
            } else if i.Relationship == RelationCache {
                let cache = i.Anonymous.Cache;
                match cache.Level {
                    2 => l2 += cache.Size as u64,
                    3 => l3 += cache.Size as u64,
                    _ => {}
                }
            }
        }
        (cores, l2, l3)
    }
}

fn cpu_arch() -> String {
    match std::env::var("PROCESSOR_ARCHITECTURE").unwrap_or_default().as_str() {
        "AMD64" => "x64 · 64 bits".into(),
        "ARM64" => "ARM64 · 64 bits".into(),
        "x86" => "x86 · 32 bits".into(),
        other => other.to_string(),
    }
}

/// The graphics card with the most dedicated memory (the RX 580, not the
/// Microsoft Basic Render Driver): name, dedicated/shared bytes and how
/// much dedicated memory is in use right now, via DXGI.
fn gpu() -> (String, u64, u64, u64) {
    use windows::core::Interface;
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter3, IDXGIFactory1, DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
        DXGI_QUERY_VIDEO_MEMORY_INFO,
    };
    let mut best = (String::new(), 0u64, 0u64, 0u64);
    unsafe {
        if let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() {
            let mut i = 0;
            while let Ok(adapter) = factory.EnumAdapters1(i) {
                if let Ok(desc) = adapter.GetDesc1() {
                    let end = desc
                        .Description
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(desc.Description.len());
                    let name = String::from_utf16_lossy(&desc.Description[..end])
                        .trim()
                        .to_string();
                    let vram = desc.DedicatedVideoMemory as u64;
                    if vram > best.1 && !name.to_lowercase().contains("basic render") {
                        let mut used = 0u64;
                        if let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() {
                            let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
                            if adapter3
                                .QueryVideoMemoryInfo(
                                    0,
                                    DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
                                    &mut info,
                                )
                                .is_ok()
                            {
                                used = info.CurrentUsage;
                            }
                        }
                        best = (name, vram, desc.SharedSystemMemory as u64, used);
                    }
                }
                i += 1;
            }
        }
    }
    best
}

/// Driver version from the display-class registry key whose DriverDesc
/// matches the adapter name ("31.0.21921.1000" style; empty when unknown).
fn gpu_driver(gpu_name: &str) -> String {
    let class = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let Ok(root) =
        RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(class, KEY_READ)
    else {
        return String::new();
    };
    let want = gpu_name.to_lowercase();
    for name in root.enum_keys().flatten() {
        let Ok(sub) = root.open_subkey_with_flags(&name, KEY_READ) else { continue };
        let desc = sub
            .get_value::<String, _>("DriverDesc")
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        if !desc.is_empty() && (desc == want || want.contains(&desc) || desc.contains(&want)) {
            return sub
                .get_value::<String, _>("DriverVersion")
                .unwrap_or_default()
                .trim()
                .to_string();
        }
    }
    String::new()
}

/// RAM sticks from the raw SMBIOS table: type ("DDR3"), configured speed,
/// how many sticks are installed and how many slots the board has.
/// (Type 17 = memory device, type 16 = physical memory array.)
fn ram_sticks() -> (String, u32, u32, u32) {
    use windows::Win32::System::SystemInformation::{GetSystemFirmwareTable, RSMB};
    let table = unsafe {
        let size = GetSystemFirmwareTable(RSMB, 0, None);
        if size == 0 || size > 4 * 1024 * 1024 {
            return Default::default();
        }
        let mut buf = vec![0u8; size as usize];
        let got = GetSystemFirmwareTable(RSMB, 0, Some(&mut buf));
        if got == 0 {
            return Default::default();
        }
        buf.truncate(got as usize);
        buf
    };
    // RawSMBIOSData header is 8 bytes; structures follow.
    let mut at = 8usize;
    let (mut kind, mut speed, mut sticks, mut slots) = (String::new(), 0u32, 0u32, 0u32);
    while at + 4 <= table.len() {
        let (ty, len) = (table[at], table[at + 1] as usize);
        if len < 4 || at + len > table.len() {
            break;
        }
        let s = &table[at..at + len];
        let u16le = |off: usize| -> u32 {
            if off + 2 <= s.len() {
                u16::from_le_bytes([s[off], s[off + 1]]) as u32
            } else {
                0
            }
        };
        match ty {
            16 => slots = slots.max(u16le(0x0D)),
            17 => {
                let size = u16le(0x0C);
                if size > 0 {
                    sticks += 1;
                    if kind.is_empty() && s.len() > 0x12 {
                        kind = match s[0x12] {
                            0x12 => "DDR",
                            0x13 | 0x14 => "DDR2",
                            0x18 => "DDR3",
                            0x1A => "DDR4",
                            0x1B => "LPDDR",
                            0x1C => "LPDDR2",
                            0x1D => "LPDDR3",
                            0x1E => "LPDDR4",
                            0x22 => "DDR5",
                            0x23 => "LPDDR5",
                            _ => "",
                        }
                        .to_string();
                    }
                    // Configured speed (0x20) beats the stick's rated speed.
                    let configured = u16le(0x20);
                    let rated = u16le(0x15);
                    let mhz = if configured > 0 && configured < 0xFFFF {
                        configured
                    } else if rated < 0xFFFF {
                        rated
                    } else {
                        0
                    };
                    if mhz > 0 && (speed == 0 || mhz < speed) {
                        speed = mhz;
                    }
                }
            }
            127 => break,
            _ => {}
        }
        // Skip the formatted area, then the string set (double NUL).
        let mut next = at + len;
        while next + 1 < table.len() && !(table[next] == 0 && table[next + 1] == 0) {
            next += 1;
        }
        at = next + 2;
    }
    (kind, speed, sticks, slots)
}

/// Motherboard "Manufacturer Model" from the BIOS registry key, dropping
/// the placeholder strings boards ship with.
fn board() -> String {
    let key = r"HARDWARE\DESCRIPTION\System\BIOS";
    let clean = |v: String| {
        let v = v.trim().to_string();
        let low = v.to_lowercase();
        if low.is_empty()
            || low.contains("to be filled")
            || low.contains("default string")
            || low == "none"
            || low == "unknown"
        {
            String::new()
        } else {
            v
        }
    };
    let maker = clean(reg_string(key, "BaseBoardManufacturer"));
    let model = clean(reg_string(key, "BaseBoardProduct"));
    match (maker.is_empty(), model.is_empty()) {
        (false, false) if !model.to_lowercase().starts_with(&maker.to_lowercase()) => {
            format!("{maker} {model}")
        }
        (_, false) => model,
        (false, true) => maker,
        _ => String::new(),
    }
}

fn specs() -> Specs {
    static SPECS: OnceLock<Specs> = OnceLock::new();
    SPECS
        .get_or_init(|| {
            let cpu_key = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0";
            let cpu_name = reg_string(cpu_key, "ProcessorNameString");
            let threads = std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(0);
            let (cpu_cores, cpu_cache_l2, cpu_cache_l3) = cpu_topology();
            let (gpu_name, gpu_vram, gpu_shared, _) = gpu();
            let gpu_driver = gpu_driver(&gpu_name);
            let (ram_type, ram_speed, ram_sticks, ram_slots) = ram_sticks();
            // ProductName still says "Windows 10" on Windows 11; the build
            // number (22000+) is what tells them apart.
            let build: u32 =
                reg_string(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentBuildNumber")
                    .parse()
                    .unwrap_or(0);
            let mut os_name =
                reg_string(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "ProductName");
            if build >= 22000 {
                os_name = os_name.replace("Windows 10", "Windows 11");
            }
            if os_name.is_empty() {
                os_name = if build >= 22000 { "Windows 11".into() } else { "Windows".into() };
            }
            let display =
                reg_string(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "DisplayVersion");
            let os_version = if display.is_empty() {
                crate::winapi::os_version()
            } else if build > 0 {
                format!("{display} · build {build}")
            } else {
                display
            };
            Specs {
                cpu_name,
                cpu_cores,
                cpu_threads: threads,
                cpu_mhz: reg_dword(cpu_key, "~MHz"),
                cpu_arch: cpu_arch(),
                cpu_cache_l2,
                cpu_cache_l3,
                gpu_name,
                gpu_vram,
                gpu_shared,
                gpu_driver,
                ram_type,
                ram_speed,
                ram_sticks,
                ram_slots,
                os_name,
                os_version,
                board: board(),
            }
        })
        .clone()
}

/// (total, available) physical memory in bytes.
fn memory() -> (u64, u64) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    if unsafe { GlobalMemoryStatusEx(&mut m) }.is_ok() {
        (m.ullTotalPhys, m.ullAvailPhys)
    } else {
        (0, 0)
    }
}

/// Whole-PC CPU use since the last call (kernel time includes idle), as a
/// percentage; None on the first call, when there's nothing to compare.
fn cpu_percent() -> Option<f64> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetSystemTimes;
    static PREV: Mutex<Option<(u64, u64)>> = Mutex::new(None); // (idle, total)
    let ticks = |t: FILETIME| ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64;
    let (mut idle, mut kernel, mut user) =
        (FILETIME::default(), FILETIME::default(), FILETIME::default());
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
    let now = (ticks(idle), ticks(kernel) + ticks(user));
    let mut prev = PREV.lock().unwrap();
    let out = match *prev {
        Some((pi, pt)) if now.1 > pt => {
            let busy = (now.1 - pt).saturating_sub(now.0.saturating_sub(pi));
            Some((busy as f64 / (now.1 - pt) as f64 * 100.0).clamp(0.0, 100.0))
        }
        _ => None,
    };
    *prev = Some(now);
    out
}

/// Primary display's current mode: (width, height, Hz), zeros when unknown.
fn display() -> (u32, u32, u32) {
    use windows::core::PCWSTR;
    use windows::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS};
    let mut mode = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    let ok = unsafe {
        EnumDisplaySettingsW(PCWSTR::null(), ENUM_CURRENT_SETTINGS, &mut mode).as_bool()
    };
    if ok {
        (mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency)
    } else {
        (0, 0, 0)
    }
}

pub fn info() -> Value {
    let s = specs();
    let (ram_total, ram_free) = memory();
    let (_, _, _, gpu_vram_used) = gpu();
    let (display_w, display_h, display_hz) = display();
    let uptime_secs = unsafe {
        windows::Win32::System::SystemInformation::GetTickCount64() / 1000
    };
    json!({
        "cpuName": s.cpu_name,
        "cpuCores": s.cpu_cores,
        "cpuThreads": s.cpu_threads,
        "cpuMhz": s.cpu_mhz,
        "cpuArch": s.cpu_arch,
        "cpuCacheL2": s.cpu_cache_l2,
        "cpuCacheL3": s.cpu_cache_l3,
        "cpuPercent": cpu_percent(),
        "gpuName": s.gpu_name,
        "gpuVram": s.gpu_vram,
        "gpuVramUsed": gpu_vram_used,
        "gpuShared": s.gpu_shared,
        "gpuDriver": s.gpu_driver,
        "ramTotal": ram_total,
        "ramFree": ram_free,
        "ramType": s.ram_type,
        "ramSpeed": s.ram_speed,
        "ramSticks": s.ram_sticks,
        "ramSlots": s.ram_slots,
        "osName": s.os_name,
        "osVersion": s.os_version,
        "board": s.board,
        "displayW": display_w,
        "displayH": display_h,
        "displayHz": display_hz,
        "uptimeSecs": uptime_secs,
    })
}
