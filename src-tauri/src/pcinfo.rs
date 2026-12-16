//! "This PC" card on Home's Explore: CPU, GPU, RAM and temperatures, read
//! straight from Windows (registry + DXGI + SMBIOS + a few kernel32 calls).
//! The static parts (names, core counts, totals, driver, board) are cached
//! after the first call; while Explore is expanded the renderer asks
//! `live()` every second for just the moving numbers (CPU/GPU/RAM use),
//! which is only the already-open performance counters, the system times
//! and the memory status — no registry, DXGI or SMBIOS reads per tick.
//! Anything Windows won't say is simply left out of the card.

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
    gpu_luid: String,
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
/// Microsoft Basic Render Driver): name, dedicated/shared bytes, how much
/// dedicated memory DXGI says is in use, and the adapter LUID in the
/// "luid_0x........_0x........" form the GPU performance counters use.
fn gpu() -> (String, u64, u64, u64, String) {
    use windows::core::Interface;
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter3, IDXGIFactory1, DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
        DXGI_QUERY_VIDEO_MEMORY_INFO,
    };
    let mut best = (String::new(), 0u64, 0u64, 0u64, String::new());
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
                        let luid = format!(
                            "luid_0x{:08x}_0x{:08x}",
                            desc.AdapterLuid.HighPart as u32, desc.AdapterLuid.LowPart
                        );
                        best = (name, vram, desc.SharedSystemMemory as u64, used, luid);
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
            let (gpu_name, gpu_vram, gpu_shared, _, gpu_luid) = gpu();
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
                gpu_luid,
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


/// Live GPU load from Windows' "GPU Engine" counters (the same source Task
/// Manager uses): the busiest 3D engine of the chosen adapter, summed over
/// processes, plus dedicated VRAM in use from "GPU Adapter Memory" (DXGI's
/// CurrentUsage reads 0 on some drivers, the RX 580's included). The query
/// stays open between calls — the card asks every second while Explore
/// is expanded — and the first call primes it with a short interval so the
/// percentage shows straight away. (None, 0) when Windows won't say.
fn gpu_usage(luid: &str) -> (Option<f64>, u64) {
    use windows::core::w;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
        PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W,
        PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
    };
    struct Counters {
        query: PDH_HQUERY,
        engine: PDH_HCOUNTER,
        memory: PDH_HCOUNTER,
    }
    // Only ever touched under the Mutex below.
    unsafe impl Send for Counters {}
    static COUNTERS: Mutex<Option<Counters>> = Mutex::new(None);
    let mut slot = COUNTERS.lock().unwrap();
    if slot.is_none() {
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(None, 0, &mut query) != 0 {
                return (None, 0);
            }
            let (mut engine, mut memory) = (PDH_HCOUNTER::default(), PDH_HCOUNTER::default());
            let ok = PdhAddEnglishCounterW(
                query,
                w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"),
                0,
                &mut engine,
            ) == 0
                && PdhAddEnglishCounterW(
                    query,
                    w!("\\GPU Adapter Memory(*)\\Dedicated Usage"),
                    0,
                    &mut memory,
                ) == 0;
            if !ok {
                let _ = PdhCloseQuery(query);
                return (None, 0);
            }
            PdhCollectQueryData(query);
            // Utilization is a rate: it needs an interval between collects.
            std::thread::sleep(std::time::Duration::from_millis(300));
            *slot = Some(Counters { query, engine, memory });
        }
    }
    let counters = slot.as_ref().unwrap();
    // (instance name, value) rows of one wildcard counter.
    let rows = |counter: PDH_HCOUNTER| -> Vec<(String, f64)> {
        let mut out = Vec::new();
        unsafe {
            let (mut size, mut count) = (0u32, 0u32);
            PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, None);
            if size == 0 {
                return out;
            }
            let mut buf = vec![0u64; (size as usize).div_ceil(8)];
            let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
            if PdhGetFormattedCounterArrayW(
                counter,
                PDH_FMT_DOUBLE,
                &mut size,
                &mut count,
                Some(items),
            ) != 0
            {
                return out;
            }
            for i in 0..count as usize {
                let it = &*items.add(i);
                if let Ok(name) = it.szName.to_string() {
                    out.push((name.to_lowercase(), it.FmtValue.Anonymous.doubleValue));
                }
            }
        }
        out
    };
    if unsafe { PdhCollectQueryData(counters.query) } != 0 {
        return (None, 0);
    }
    // Instances look like pid_1234_luid_0x.._0x.._phys_0_eng_0_engtype_3D:
    // keep the chosen adapter's, sum per engine, busiest engine wins (a
    // card can expose several 3D engines; Task Manager shows the busiest).
    let mut engines: std::collections::HashMap<String, f64> = Default::default();
    for (name, value) in rows(counters.engine) {
        if !luid.is_empty() && !name.contains(luid) {
            continue;
        }
        let eng = name
            .split('_')
            .collect::<Vec<_>>()
            .windows(2)
            .find(|w| w[0] == "eng")
            .map(|w| w[1].to_string())
            .unwrap_or_default();
        *engines.entry(eng).or_insert(0.0) += value.max(0.0);
    }
    let percent = engines
        .values()
        .fold(None::<f64>, |best, v| Some(best.map_or(*v, |b| b.max(*v))))
        .map(|v| v.clamp(0.0, 100.0));
    // Adapter-memory instances are just luid_0x.._0x.._phys_0.
    let vram_used = rows(counters.memory)
        .into_iter()
        .filter(|(name, _)| luid.is_empty() || name.contains(luid))
        .map(|(_, v)| v.max(0.0) as u64)
        .max()
        .unwrap_or(0);
    (percent, vram_used)
}

/// The CPU's real clock right now, in MHz: Windows' "% Processor
/// Performance" counter (the same source Task Manager's speed comes
/// from — 100% is the base clock, turbo reads above it, idle below)
/// times the base MHz from the registry. None when Windows won't say,
/// so the card shows only the base clock instead of inventing one.
/// The query stays open between the card's one-second ticks.
fn cpu_mhz_now(base_mhz: u32) -> Option<u32> {
    use windows::core::w;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhOpenQueryW,
        PdhGetFormattedCounterValue, PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE,
        PDH_HCOUNTER, PDH_HQUERY,
    };
    if base_mhz == 0 {
        return None;
    }
    struct Counter {
        query: PDH_HQUERY,
        perf: PDH_HCOUNTER,
    }
    // Only ever touched under the Mutex below.
    unsafe impl Send for Counter {}
    static COUNTER: Mutex<Option<Counter>> = Mutex::new(None);
    let mut slot = COUNTER.lock().unwrap();
    if slot.is_none() {
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(None, 0, &mut query) != 0 {
                return None;
            }
            let mut perf = PDH_HCOUNTER::default();
            let ok = PdhAddEnglishCounterW(
                query,
                w!("\\Processor Information(_Total)\\% Processor Performance"),
                0,
                &mut perf,
            ) == 0;
            if !ok {
                let _ = PdhCloseQuery(query);
                return None;
            }
            PdhCollectQueryData(query);
            // A rate: it needs an interval between collects.
            std::thread::sleep(std::time::Duration::from_millis(300));
            *slot = Some(Counter { query, perf });
        }
    }
    let counter = slot.as_ref().unwrap();
    unsafe {
        if PdhCollectQueryData(counter.query) != 0 {
            return None;
        }
        let mut value = PDH_FMT_COUNTERVALUE::default();
        if PdhGetFormattedCounterValue(counter.perf, PDH_FMT_DOUBLE, None, &mut value) != 0 {
            return None;
        }
        let percent = value.Anonymous.doubleValue;
        if percent > 0.0 {
            Some((base_mhz as f64 * percent / 100.0).round() as u32)
        } else {
            None
        }
    }
}


/// The graphics card's real temperature in °C, from AMD's own driver
/// library (ADL, loaded from atiadlxx.dll at runtime — no build-time
/// dependency, and simply absent on a PC without an AMD card). The
/// RX 580 answers Overdrive5 (and 6); the value comes back in
/// millidegrees. None when the driver won't say, so the card leaves
/// the number out instead of inventing one. The ADL context is created
/// once and kept; a tick is one driver query.
fn gpu_temp_c() -> Option<i32> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(name: *const u16) -> isize;
        fn GetProcAddress(module: isize, name: *const u8) -> usize;
    }
    // ADL allocates through this callback. No #[link(name = "ucrtbase")]
    // for malloc: the Windows SDK ships no ucrtbase.lib import library
    // (only ucrt.lib), so naming it fails the link with LNK1181. Rust's
    // global allocator on MSVC is malloc underneath, so ADL freeing the
    // block with free() stays compatible.
    unsafe extern "system" fn adl_malloc(size: i32) -> *mut c_void {
        let layout = std::alloc::Layout::from_size_align(size.max(1) as usize, 16);
        match layout {
            Ok(layout) => unsafe { std::alloc::alloc(layout) as *mut c_void },
            Err(_) => std::ptr::null_mut(),
        }
    }
    #[repr(C)]
    struct AdlTemperature {
        size: i32,
        temperature: i32, // millidegrees Celsius
    }
    type Create = unsafe extern "system" fn(
        Option<unsafe extern "system" fn(i32) -> *mut c_void>,
        i32,
        *mut isize,
    ) -> i32;
    type Count = unsafe extern "system" fn(isize, *mut i32) -> i32;
    type Temp5 = unsafe extern "system" fn(isize, i32, i32, *mut AdlTemperature) -> i32;
    type Temp6 = unsafe extern "system" fn(isize, i32, *mut i32) -> i32;
    struct Adl {
        context: isize,
        adapters: i32,
        temp5: Option<Temp5>,
        temp6: Option<Temp6>,
    }
    // Only ever touched under the Mutex below.
    unsafe impl Send for Adl {}
    static ADL: Mutex<Option<Option<Adl>>> = Mutex::new(None);
    let mut slot = ADL.lock().unwrap();
    if slot.is_none() {
        *slot = Some(unsafe {
            let mut lib = 0isize;
            for name in ["atiadlxx.dll", "atiadlxy.dll"] {
                let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
                lib = LoadLibraryW(wide.as_ptr());
                if lib != 0 {
                    break;
                }
            }
            if lib == 0 {
                None
            } else {
                let proc = |name: &[u8]| unsafe { GetProcAddress(lib, name.as_ptr()) };
                let create = proc(b"ADL2_Main_Control_Create\0");
                let count = proc(b"ADL2_Adapter_NumberOfAdapters_Get\0");
                let temp5 = proc(b"ADL2_Overdrive5_Temperature_Get\0");
                let temp6 = proc(b"ADL2_Overdrive6_Temperature_Get\0");
                if create == 0 || count == 0 || (temp5 == 0 && temp6 == 0) {
                    None
                } else {
                    let create: Create = std::mem::transmute(create);
                    let count: Count = std::mem::transmute(count);
                    let mut context = 0isize;
                    let mut adapters = 0i32;
                    if create(Some(adl_malloc), 1, &mut context) != 0
                        || context == 0
                        || count(context, &mut adapters) != 0
                        || adapters <= 0
                    {
                        None
                    } else {
                        Some(Adl {
                            context,
                            adapters,
                            temp5: if temp5 != 0 {
                                Some(std::mem::transmute(temp5))
                            } else {
                                None
                            },
                            temp6: if temp6 != 0 {
                                Some(std::mem::transmute(temp6))
                            } else {
                                None
                            },
                        })
                    }
                }
            }
        });
    }
    let adl = slot.as_ref().unwrap().as_ref()?;
    // First adapter that answers with a believable temperature wins
    // (on this PC there is only the RX 580; the Xeon has no graphics).
    for adapter in 0..adl.adapters {
        let mut milli = 0i32;
        let ok = unsafe {
            if let Some(temp5) = adl.temp5 {
                let mut t = AdlTemperature {
                    size: std::mem::size_of::<AdlTemperature>() as i32,
                    temperature: 0,
                };
                if temp5(adl.context, adapter, 0, &mut t) == 0 {
                    milli = t.temperature;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        let ok = ok
            || unsafe {
                match adl.temp6 {
                    Some(temp6) => temp6(adl.context, adapter, &mut milli) == 0,
                    None => false,
                }
            };
        if ok {
            let c = (milli as f64 / 1000.0).round() as i32;
            if (1..=120).contains(&c) {
                return Some(c);
            }
        }
    }
    None
}

/// The motherboard thermal zone in °C, from Windows' "Thermal Zone
/// Information" counter (the ACPI zone the firmware declares — a board
/// sensor, not the processor die, which Windows does not expose to a
/// normal program at all). The counter reports Kelvin; a value outside
/// a believable range, or no zone at all, reads as None so the card
/// leaves it out instead of showing a made-up number.
fn board_temp_c() -> Option<i32> {
    use windows::core::w;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
        PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W,
        PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
    };
    struct Counter {
        query: PDH_HQUERY,
        temp: PDH_HCOUNTER,
    }
    // Only ever touched under the Mutex below.
    unsafe impl Send for Counter {}
    static COUNTER: Mutex<Option<Option<Counter>>> = Mutex::new(None);
    let mut slot = COUNTER.lock().unwrap();
    if slot.is_none() {
        *slot = Some(unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(None, 0, &mut query) != 0 {
                None
            } else {
                let mut temp = PDH_HCOUNTER::default();
                if PdhAddEnglishCounterW(
                    query,
                    w!("\\Thermal Zone Information(*)\\Temperature"),
                    0,
                    &mut temp,
                ) != 0
                {
                    let _ = PdhCloseQuery(query);
                    None
                } else {
                    Some(Counter { query, temp })
                }
            }
        });
    }
    let counter = slot.as_ref().unwrap().as_ref()?;
    unsafe {
        if PdhCollectQueryData(counter.query) != 0 {
            return None;
        }
        let (mut size, mut count) = (0u32, 0u32);
        PdhGetFormattedCounterArrayW(counter.temp, PDH_FMT_DOUBLE, &mut size, &mut count, None);
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
        if PdhGetFormattedCounterArrayW(
            counter.temp,
            PDH_FMT_DOUBLE,
            &mut size,
            &mut count,
            Some(items),
        ) != 0
        {
            return None;
        }
        let mut best: Option<i32> = None;
        for i in 0..count as usize {
            let kelvin = (*items.add(i)).FmtValue.Anonymous.doubleValue;
            // A few firmwares report deci-Kelvin through this counter.
            let kelvin = if kelvin > 1000.0 { kelvin / 10.0 } else { kelvin };
            let c = (kelvin - 273.15).round() as i32;
            if (5..=100).contains(&c) {
                best = Some(best.map_or(c, |b| b.max(c)));
            }
        }
        best
    }
}

/// The processor's real temperature in °C, read from MSI Afterburner's
/// hardware-monitoring shared memory ("MAHMSharedMemory") when it is
/// running — which it already is on this PC, in the background. Windows
/// itself never tells a normal program the CPU temperature (that needs
/// a kernel driver), and bundling one (LibreHardwareMonitor/PawnIO:
/// administrator prompt, driver install, antivirus attention in Xbox
/// mode) or asking for HWiNFO (another install, shared memory off by
/// default, free edition stops publishing after 12 hours) is far more
/// friction than reading what Afterburner already publishes. Read-only
/// mapping, opened and closed per tick while Explore is expanded, so
/// Afterburner starting or closing is picked up on the next second.
/// Returns the temperature plus why there is none: "closed" (no shared
/// memory — Afterburner is not running) or "no-source" (running, but
/// its CPU temperature graph is not active). Never an invented number.
fn cpu_temp_c() -> (Option<i32>, &'static str) {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenFileMappingW(access: u32, inherit: i32, name: *const u16) -> isize;
        fn MapViewOfFile(
            mapping: isize,
            access: u32,
            offset_high: u32,
            offset_low: u32,
            bytes: usize,
        ) -> *const u8;
        fn UnmapViewOfFile(view: *const u8) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const FILE_MAP_READ: u32 = 0x0004;
    let name: Vec<u16> = "MAHMSharedMemory".encode_utf16().chain([0]).collect();
    unsafe {
        let mapping = OpenFileMappingW(FILE_MAP_READ, 0, name.as_ptr());
        if mapping == 0 {
            return (None, "closed");
        }
        let view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
        if view.is_null() {
            CloseHandle(mapping);
            return (None, "closed");
        }
        let u32_at = |off: usize| unsafe {
            u32::from_le_bytes(view.add(off).cast::<[u8; 4]>().read_unaligned())
        };
        // 'MAHM' valid, 0xDEAD marked for deallocation (Afterburner closing).
        let signature = u32_at(0);
        let header_size = u32_at(8) as usize;
        let entries = u32_at(12) as usize;
        let entry_size = u32_at(16) as usize;
        let mut result = (None, "no-source");
        if (signature == 0x4D41_484D || signature == 0x4D48_414D)
            && (24..=256).contains(&header_size)
            && entries <= 512
            && (1304..=4096).contains(&entry_size)
        {
            // Last polling time (time_t after the five header DWORDs):
            // a mapping nobody has polled for half a minute is stale,
            // not a live temperature.
            let polled = view.add(20).cast::<i64>().read_unaligned();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            if polled > 1_500_000_000 && now - polled > 30 {
                result = (None, "closed");
            } else {
                // Entry: five MAX_PATH strings (name, units, localized
                // name, localized units, format), then the float data.
                let text = |off: usize| {
                    let bytes = unsafe { std::slice::from_raw_parts(view.add(off), 260) };
                    let end = bytes.iter().position(|&b| b == 0).unwrap_or(260);
                    String::from_utf8_lossy(&bytes[..end]).to_lowercase()
                };
                let (mut package, mut hottest_core) = (None::<i32>, None::<i32>);
                for i in 0..entries {
                    let at = header_size + i * entry_size;
                    let src = text(at);
                    let localized = text(at + 520);
                    let is_cpu_temp = (src.contains("cpu") && src.contains("temperature"))
                        || (localized.contains("cpu") && localized.contains("temperatura"));
                    if !is_cpu_temp {
                        continue;
                    }
                    let data = view.add(at + 1300).cast::<f32>().read_unaligned();
                    // FLT_MAX means "not available right now" in MAHM.
                    if !data.is_finite() || data >= f32::MAX / 2.0 {
                        continue;
                    }
                    let c = data.round() as i32;
                    if !(1..=120).contains(&c) {
                        continue;
                    }
                    if src == "cpu temperature" || src.contains("package") {
                        package = Some(package.map_or(c, |p| p.max(c)));
                    } else {
                        hottest_core = Some(hottest_core.map_or(c, |h| h.max(c)));
                    }
                }
                if let Some(c) = package.or(hottest_core) {
                    result = (Some(c), "ok");
                }
            }
        }
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        result
    }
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

/// Only the numbers that move, for the card's one-second tick while
/// Explore is expanded: CPU and GPU load, video memory in use and RAM
/// free. The static specs come from the cache (the first call fills it),
/// so a tick is the performance counters, GetSystemTimes and
/// GlobalMemoryStatusEx and nothing heavier.
pub fn live() -> Value {
    let s = specs();
    let (ram_total, ram_free) = memory();
    let (gpu_percent, gpu_vram_used) = gpu_usage(&s.gpu_luid);
    let (cpu_temp_c, cpu_temp_source) = cpu_temp_c();
    json!({
        "cpuPercent": cpu_percent(),
        "cpuMhzNow": cpu_mhz_now(s.cpu_mhz),
        "gpuPercent": gpu_percent,
        "gpuVramUsed": gpu_vram_used,
        "ramTotal": ram_total,
        "ramFree": ram_free,
        "cpuTempC": cpu_temp_c,
        "cpuTempSource": cpu_temp_source,
        "gpuTempC": gpu_temp_c(),
        "boardTempC": board_temp_c(),
    })
}

pub fn info() -> Value {
    let s = specs();
    let (ram_total, ram_free) = memory();
    let (_, _, _, dxgi_vram_used, _) = gpu();
    let (gpu_percent, pdh_vram_used) = gpu_usage(&s.gpu_luid);
    let gpu_vram_used = if dxgi_vram_used > 0 { dxgi_vram_used } else { pdh_vram_used };
    let (cpu_temp_c, cpu_temp_source) = cpu_temp_c();
    let (display_w, display_h, display_hz) = display();
    let uptime_secs = unsafe {
        windows::Win32::System::SystemInformation::GetTickCount64() / 1000
    };
    json!({
        "cpuName": s.cpu_name,
        "cpuCores": s.cpu_cores,
        "cpuThreads": s.cpu_threads,
        "cpuMhz": s.cpu_mhz,
        "cpuMhzNow": cpu_mhz_now(s.cpu_mhz),
        "cpuArch": s.cpu_arch,
        "cpuCacheL2": s.cpu_cache_l2,
        "cpuCacheL3": s.cpu_cache_l3,
        "cpuPercent": cpu_percent(),
        "gpuName": s.gpu_name,
        "gpuVram": s.gpu_vram,
        "gpuVramUsed": gpu_vram_used,
        "gpuPercent": gpu_percent,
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
        "cpuTempC": cpu_temp_c,
        "cpuTempSource": cpu_temp_source,
        "gpuTempC": gpu_temp_c(),
        "boardTempC": board_temp_c(),
    })
}
