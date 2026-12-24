//! Memory the computer can still give to new processes.

/// Free physical memory in bytes; `None` where it cannot be measured, which
/// never means zero.
#[must_use]
pub fn available_memory() -> Option<u64> {
    platform::available_memory()
}

#[cfg(windows)]
mod platform {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    pub(super) fn available_memory() -> Option<u64> {
        let mut status = MEMORYSTATUSEX {
            dwLength: u32::try_from(std::mem::size_of::<MEMORYSTATUSEX>()).ok()?,
            ..Default::default()
        };
        // SAFETY: `status` is a valid structure whose length field is set.
        let measured = unsafe { GlobalMemoryStatusEx(&raw mut status) };
        // Commit can run out before physical memory does.
        (measured != 0).then(|| status.ullAvailPhys.min(status.ullAvailPageFile))
    }
}

#[cfg(target_os = "linux")]
mod platform {
    pub(super) fn available_memory() -> Option<u64> {
        let text = std::fs::read_to_string("/proc/meminfo").ok()?;
        let line = text
            .lines()
            .find_map(|line| line.strip_prefix("MemAvailable:"))?;
        let kilobytes: u64 = line.trim().strip_suffix("kB")?.trim().parse().ok()?;
        kilobytes.checked_mul(1024)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    pub(super) fn available_memory() -> Option<u64> {
        None
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(any(windows, target_os = "linux"))]
    fn this_computer_reports_its_memory() {
        assert!(super::available_memory().is_some_and(|bytes| bytes > 1024 * 1024));
    }
}
