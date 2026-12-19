//! Measures this computer: memory, disk, processor and, through NVML, the NVIDIA GPU.
//! NVML is loaded from the driver at run time: without it the GPU measures are unknown.
use crate::resources::Metrics;
use std::ffi::c_void;
use std::path::Path;
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::GetSystemTimes;

type Device = *mut c_void;

#[repr(C)]
#[derive(Default)]
struct NvmlMemory {
    total: u64,
    free: u64,
    used: u64,
}

#[repr(C)]
#[derive(Default)]
struct NvmlUtilization {
    gpu: u32,
    memory: u32,
}

/// The few NVML entry points that are used. The library stays loaded for the life of the agent.
struct Nvml {
    device: Device,
    temperature: unsafe extern "C" fn(Device, u32, *mut u32) -> i32,
    memory: unsafe extern "C" fn(Device, *mut NvmlMemory) -> i32,
    utilization: unsafe extern "C" fn(Device, *mut NvmlUtilization) -> i32,
}

fn function(library: *mut c_void, name: &[u8]) -> Option<unsafe extern "system" fn() -> isize> {
    // SAFETY: `name` ends with a nul byte and the library handle is valid.
    unsafe { GetProcAddress(library, name.as_ptr()) }
}

impl Nvml {
    fn load() -> Option<Self> {
        // The driver puts the library in System32; older ones kept it with nvidia-smi.
        let paths = [
            "nvml.dll",
            r"C:\Program Files\NVIDIA Corporation\NVSMI\nvml.dll",
        ];
        let library = paths.iter().find_map(|path| {
            let path = crate::win::wide(path);
            // SAFETY: the path is a nul-terminated wide string.
            let handle = unsafe { LoadLibraryW(path.as_ptr()) };
            (!handle.is_null()).then_some(handle)
        })?;
        // SAFETY: each pointer is converted to the documented NVML signature of its name.
        unsafe {
            let init: unsafe extern "C" fn() -> i32 =
                std::mem::transmute(function(library, b"nvmlInit_v2\0")?);
            let by_index: unsafe extern "C" fn(u32, *mut Device) -> i32 =
                std::mem::transmute(function(library, b"nvmlDeviceGetHandleByIndex_v2\0")?);
            let temperature: unsafe extern "C" fn(Device, u32, *mut u32) -> i32 =
                std::mem::transmute(function(library, b"nvmlDeviceGetTemperature\0")?);
            let memory: unsafe extern "C" fn(Device, *mut NvmlMemory) -> i32 =
                std::mem::transmute(function(library, b"nvmlDeviceGetMemoryInfo\0")?);
            let utilization: unsafe extern "C" fn(Device, *mut NvmlUtilization) -> i32 =
                std::mem::transmute(function(library, b"nvmlDeviceGetUtilizationRates\0")?);
            if init() != 0 {
                return None;
            }
            // The first NVIDIA device: an integrated GPU is not listed by NVML.
            let mut device = std::ptr::null_mut();
            (by_index(0, &raw mut device) == 0 && !device.is_null()).then_some(Self {
                device,
                temperature,
                memory,
                utilization,
            })
        }
    }

    fn read(&self, metrics: &mut Metrics) {
        // SAFETY: the device is valid and each structure matches its NVML declaration.
        unsafe {
            let mut celsius = 0_u32;
            if (self.temperature)(self.device, 0, &raw mut celsius) == 0 {
                metrics.gpu_temperature_c = Some(i64::from(celsius));
            }
            let mut memory = NvmlMemory::default();
            if (self.memory)(self.device, &raw mut memory) == 0 {
                metrics.vram_total_bytes = Some(memory.total);
                metrics.vram_used_bytes = Some(memory.used);
            }
            let mut load = NvmlUtilization::default();
            if (self.utilization)(self.device, &raw mut load) == 0 {
                metrics.gpu_percent = Some(f64::from(load.gpu));
            }
        }
    }
}

fn ticks(time: &FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

pub struct Meter {
    nvml: Option<Nvml>,
    /// Idle and total processor time at the previous sample.
    cpu: Option<(u64, u64)>,
}

impl Meter {
    pub fn new() -> Self {
        Self {
            nvml: Nvml::load(),
            cpu: None,
        }
    }

    pub fn has_gpu(&self) -> bool {
        self.nvml.is_some()
    }

    /// Free space is measured where the agent keeps its models and workspaces.
    pub fn sample(&mut self, disk: &Path) -> Metrics {
        let mut metrics = Metrics {
            sampled_at: crate::log::now(),
            ..Metrics::default()
        };
        // SAFETY: the structure announces its own size and is only filled.
        unsafe {
            let mut status: MEMORYSTATUSEX = std::mem::zeroed();
            status.dwLength = u32::try_from(size_of::<MEMORYSTATUSEX>()).unwrap_or(0);
            if GlobalMemoryStatusEx(&raw mut status) != 0 {
                metrics.ram_total_bytes = Some(status.ullTotalPhys);
                metrics.ram_used_bytes =
                    Some(status.ullTotalPhys.saturating_sub(status.ullAvailPhys));
            }
        }
        let path = crate::win::wide(disk);
        let mut free = 0_u64;
        // SAFETY: the path is nul-terminated and only the free-bytes output is requested.
        let measured = unsafe {
            GetDiskFreeSpaceExW(
                path.as_ptr(),
                &raw mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if measured != 0 {
            metrics.disk_free_bytes = Some(free);
        }
        let (mut idle, mut kernel, mut user) = (
            FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
            FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
            FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
        );
        // SAFETY: the three structures are filled by the call.
        if unsafe { GetSystemTimes(&raw mut idle, &raw mut kernel, &raw mut user) } != 0 {
            // The kernel time includes the idle time.
            let now = (ticks(&idle), ticks(&kernel) + ticks(&user));
            if let Some((idle_before, total_before)) = self.cpu {
                let total = now.1.saturating_sub(total_before);
                if total > 0 {
                    let busy = total.saturating_sub(now.0.saturating_sub(idle_before));
                    metrics.cpu_percent = Some(busy as f64 * 100.0 / total as f64);
                }
            }
            self.cpu = Some(now);
        }
        if let Some(nvml) = &self.nvml {
            nvml.read(&mut metrics);
        }
        metrics
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_computer_can_be_measured() {
        let mut meter = Meter::new();
        let first = meter.sample(&std::env::temp_dir());
        assert!(first.ram_total_bytes.is_some_and(|total| total > 0));
        assert!(first.ram_used_bytes <= first.ram_total_bytes);
        assert!(first.disk_free_bytes.is_some());
        // The processor load needs two samples.
        assert!(first.cpu_percent.is_none());
        std::thread::sleep(std::time::Duration::from_millis(300));
        let second = meter.sample(&std::env::temp_dir());
        assert!(
            second
                .cpu_percent
                .is_some_and(|load| (0.0..=100.0).contains(&load))
        );
        assert_eq!(meter.has_gpu(), second.gpu_temperature_c.is_some());
    }

    /// Prints the GPU as the driver reports it. Run by hand on a computer with an NVIDIA GPU.
    #[test]
    #[ignore = "needs an NVIDIA driver"]
    fn the_gpu_is_measured_through_nvml() {
        let mut meter = Meter::new();
        assert!(
            meter.has_gpu(),
            "nvml.dll was not found or reports no device"
        );
        let metrics = meter.sample(&std::env::temp_dir());
        println!("{metrics:?}");
        assert!(
            metrics
                .vram_total_bytes
                .is_some_and(|total| total > 1 << 30)
        );
        assert!(
            metrics
                .gpu_temperature_c
                .is_some_and(|celsius| (10..120).contains(&celsius))
        );
    }
}
