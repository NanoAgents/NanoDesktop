//! Processes that must leave the computer to the person in front of it
//! (ADR-113): the agents of a swarm with everything they start.
//!
//! On Windows they share one Job Object with below-normal priority. Windows
//! may keep processes without a window on the one or two weakest cores, where
//! dozens of them stand still and hold up each other and the person's own;
//! each one is therefore given full execution speed. While memory
//! runs out, the largest command among them is stopped, never an agent. On
//! Linux and macOS the process group is reniced; there is no memory guard.

#[cfg(windows)]
pub use windows::background_process;

#[cfg(unix)]
/// Lowers the priority of a process group; what it starts later inherits it.
pub fn background_group(group: crate::ProcessGroupId) -> bool {
    let Ok(id) = libc::id_t::try_from(group.get()) else {
        return false;
    };
    // SAFETY: a plain syscall over integers.
    unsafe { libc::setpriority(libc::PRIO_PGRP, id, 10) == 0 }
}

#[cfg(windows)]
mod windows {
    use crate::{ProcessId, available_memory};
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr;
    use std::sync::{Mutex, OnceLock, PoisonError};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, GetLastError, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
        JOB_OBJECT_LIMIT_PRIORITY_CLASS, JOBOBJECT_BASIC_LIMIT_INFORMATION,
        JobObjectBasicLimitInformation, JobObjectBasicProcessIdList, QueryInformationJobObject,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows_sys::Win32::System::Threading::{
        BELOW_NORMAL_PRIORITY_CLASS, OpenProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, PROCESS_SET_QUOTA,
        PROCESS_TERMINATE, ProcessPowerThrottling, SetProcessInformation, TerminateProcess,
    };

    const MEGABYTE: u64 = 1024 * 1024;
    /// Below this the computer starts to swap.
    const LOW_MEMORY: u64 = 1024 * MEGABYTE;
    /// Smaller commands are left alone: stopping them frees too little.
    const LARGE_COMMAND: u64 = 1024 * MEGABYTE;
    /// Harnesses can run behind a launcher of their own.
    const AGENTS: [&str; 3] = ["claude.exe", "codex.exe", "nano-desktop.exe"];
    const MAX_PROCESSES: usize = 8192;
    const ROUND: Duration = Duration::from_millis(500);
    const LOW_ROUNDS: u32 = 3;

    struct Group {
        job: OwnedHandle,
        /// The processes the host started; their children are the harnesses.
        roots: Mutex<HashSet<u32>>,
    }

    /// Puts a process created suspended, with all it will start, into the
    /// background. Call it before the process joins a job of its own.
    pub fn background_process(process: ProcessId) -> bool {
        static GROUP: OnceLock<Option<Group>> = OnceLock::new();
        let created = GROUP.get().is_none();
        let Some(group) = GROUP.get_or_init(Group::new) else {
            return false;
        };
        if created {
            static GUARD: OnceLock<()> = OnceLock::new();
            GUARD.get_or_init(|| {
                let _ = std::thread::Builder::new()
                    .name("background-memory".into())
                    .spawn(move || group.guard());
            });
        }
        group.admit(process)
    }

    impl Group {
        fn new() -> Option<Self> {
            // SAFETY: null attributes and name create an unnamed job.
            let job = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if job.is_null() {
                return None;
            }
            // SAFETY: a new handle nobody else owns.
            let job = unsafe { OwnedHandle::from_raw_handle(job) };
            let limits = JOBOBJECT_BASIC_LIMIT_INFORMATION {
                LimitFlags: JOB_OBJECT_LIMIT_PRIORITY_CLASS,
                PriorityClass: BELOW_NORMAL_PRIORITY_CLASS,
                ..Default::default()
            };
            // SAFETY: the structure is valid and passed with its own size.
            let lowered = unsafe {
                SetInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectBasicLimitInformation,
                    (&raw const limits).cast::<c_void>(),
                    size::<JOBOBJECT_BASIC_LIMIT_INFORMATION>(),
                )
            };
            (lowered != 0).then(|| Self {
                job,
                roots: Mutex::default(),
            })
        }

        fn admit(&self, process: ProcessId) -> bool {
            let Some(handle) = open(process.get(), PROCESS_SET_QUOTA | PROCESS_TERMINATE) else {
                return false;
            };
            allow_all_cores(process.get());
            // SAFETY: both handles are open for the call.
            let assigned = unsafe {
                AssignProcessToJobObject(self.job.as_raw_handle(), handle.as_raw_handle())
            };
            if assigned == 0 {
                return false;
            }
            self.roots
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(process.get());
            true
        }

        fn guard(&self) -> ! {
            let mut low = 0;
            let mut allowed = HashSet::new();
            loop {
                std::thread::sleep(ROUND);
                // The class of a process is not passed on to its children.
                let inside = self.processes();
                for id in inside.difference(&allowed) {
                    allow_all_cores(*id);
                }
                allowed = inside;
                let short = available_memory().is_some_and(|free| free < LOW_MEMORY);
                low = if short { low + 1 } else { 0 };
                if low >= LOW_ROUNDS && self.stop_largest(LARGE_COMMAND) {
                    eprintln!("event=background_command_stopped reason=memory");
                    low = 0;
                    std::thread::sleep(Duration::from_secs(4));
                }
            }
        }

        fn stop_largest(&self, least: u64) -> bool {
            let inside = self.processes();
            let roots = {
                let mut roots = self.roots.lock().unwrap_or_else(PoisonError::into_inner);
                roots.retain(|id| inside.contains(id));
                roots.clone()
            };
            let mut seen: Vec<Seen> = snapshot()
                .into_iter()
                .filter(|process| inside.contains(&process.id))
                .collect();
            for process in &mut seen {
                process.memory = memory(process.id);
            }
            let mut stopped = false;
            for id in largest_command(&seen, &roots, least) {
                stopped |= self.stop(id);
            }
            stopped
        }

        fn stop(&self, id: u32) -> bool {
            let Some(handle) = open(id, PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION)
            else {
                return false;
            };
            let mut ours = 0;
            // SAFETY: the handles are open; the id may have been reused since
            // the snapshot, so membership is asked again of the open process.
            unsafe {
                IsProcessInJob(
                    handle.as_raw_handle(),
                    self.job.as_raw_handle(),
                    &raw mut ours,
                ) != 0
                    && ours != 0
                    && TerminateProcess(handle.as_raw_handle(), 1) != 0
            }
        }

        fn processes(&self) -> HashSet<u32> {
            // Two 32-bit counts, then the ids as pointer-sized integers.
            let mut buffer = vec![0_usize; MAX_PROCESSES + 2];
            let bytes = u32::try_from(size_of_val(buffer.as_slice())).unwrap_or(0);
            // SAFETY: the buffer is writable for `bytes` and aligned for ids.
            let read = unsafe {
                QueryInformationJobObject(
                    self.job.as_raw_handle(),
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast::<c_void>(),
                    bytes,
                    ptr::null_mut(),
                )
            };
            // SAFETY: reads the calling thread's last error.
            if read == 0 && unsafe { GetLastError() } != ERROR_MORE_DATA {
                return HashSet::new();
            }
            // SAFETY: the header is two u32 at the start of the buffer.
            let listed = unsafe { buffer.as_ptr().cast::<u32>().add(1).read() } as usize;
            buffer
                .iter()
                .skip(8 / size_of::<usize>())
                .take(listed)
                .filter_map(|id| u32::try_from(*id).ok())
                .collect()
        }
    }

    #[derive(Clone, Debug, Default)]
    struct Seen {
        id: u32,
        parent: u32,
        name: String,
        memory: u64,
    }

    /// The processes of the command that takes the most memory, first its own
    /// and then what it started: a browser spreads over a dozen of them. The
    /// bridges and the harnesses are no commands.
    fn largest_command(seen: &[Seen], roots: &HashSet<u32>, least: u64) -> Vec<u32> {
        let commands: HashMap<u32, &Seen> = seen
            .iter()
            .filter(|process| {
                !roots.contains(&process.id)
                    && !roots.contains(&process.parent)
                    && !AGENTS
                        .iter()
                        .any(|name| process.name.eq_ignore_ascii_case(name))
            })
            .map(|process| (process.id, process))
            .collect();
        let mut trees: HashMap<u32, (u64, Vec<u32>)> = HashMap::new();
        for process in commands.values() {
            let mut top = *process;
            // Ids are used again, so parents could even form a ring.
            for _ in 0..commands.len() {
                let Some(parent) = commands.get(&top.parent) else {
                    break;
                };
                top = *parent;
            }
            let (memory, ids) = trees.entry(top.id).or_default();
            *memory += process.memory;
            ids.push(process.id);
        }
        trees
            .into_iter()
            .filter(|(_, (memory, _))| *memory >= least)
            .max_by_key(|(_, (memory, _))| *memory)
            .map(|(top, (_, mut ids))| {
                ids.sort_by_key(|id| *id != top);
                ids
            })
            .unwrap_or_default()
    }

    fn size<T>() -> u32 {
        u32::try_from(size_of::<T>()).unwrap_or(0)
    }

    fn open(id: u32, access: u32) -> Option<OwnedHandle> {
        // SAFETY: a plain call; a null result is not taken as a handle.
        let handle = unsafe { OpenProcess(access, 0, id) };
        // SAFETY: a new handle nobody else owns.
        (!handle.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    /// Asks Windows not to confine the process to its power-saving cores.
    fn allow_all_cores(id: u32) -> bool {
        let Some(handle) = open(id, PROCESS_SET_INFORMATION) else {
            return false;
        };
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            StateMask: 0,
        };
        // SAFETY: the structure is valid and passed with its own size.
        unsafe {
            SetProcessInformation(
                handle.as_raw_handle(),
                ProcessPowerThrottling,
                (&raw const state).cast::<c_void>(),
                size::<PROCESS_POWER_THROTTLING_STATE>(),
            ) != 0
        }
    }

    fn memory(id: u32) -> u64 {
        let Some(handle) = open(id, PROCESS_QUERY_LIMITED_INFORMATION) else {
            return 0;
        };
        let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
        // SAFETY: the extended structure begins with the plain one, and its
        // size tells Windows which of them it is.
        let read = unsafe {
            K32GetProcessMemoryInfo(
                handle.as_raw_handle(),
                (&raw mut counters).cast::<PROCESS_MEMORY_COUNTERS>(),
                size::<PROCESS_MEMORY_COUNTERS_EX>(),
            )
        };
        if read == 0 {
            0
        } else {
            counters.PrivateUsage as u64
        }
    }

    fn snapshot() -> Vec<Seen> {
        // SAFETY: a plain call; the invalid value is not taken as a handle.
        let handle = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if handle == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        // SAFETY: a new handle nobody else owns.
        let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
        let mut entry = PROCESSENTRY32W {
            dwSize: size::<PROCESSENTRY32W>(),
            ..Default::default()
        };
        let mut found = Vec::new();
        // SAFETY: `entry` has its size set and outlives the calls.
        let mut more = unsafe { Process32FirstW(handle.as_raw_handle(), &raw mut entry) };
        while more != 0 {
            let length = entry.szExeFile.iter().position(|unit| *unit == 0);
            found.push(Seen {
                id: entry.th32ProcessID,
                parent: entry.th32ParentProcessID,
                name: String::from_utf16_lossy(&entry.szExeFile[..length.unwrap_or(0)]),
                memory: 0,
            });
            // SAFETY: as above.
            more = unsafe { Process32NextW(handle.as_raw_handle(), &raw mut entry) };
        }
        found
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::windows::process::CommandExt as _;
        use std::process::Command;
        use windows_sys::Win32::System::Threading::GetPriorityClass;

        #[test]
        fn only_a_large_command_is_stopped() {
            let process = |id, parent, name: &str, gigabytes: u64| Seen {
                id,
                parent,
                name: name.into(),
                memory: gigabytes * 1024 * MEGABYTE,
            };
            let roots = HashSet::from([1]);
            let mut seen = vec![
                process(1, 0, "node.exe", 9),
                process(2, 1, "some-harness.exe", 8),
                process(3, 9, "Codex.exe", 7),
                // Its parent has ended already.
                process(5, 77, "chrome.exe", 3),
                process(6, 2, "rg.exe", 0),
                // A browser that is large only as a whole.
                process(10, 2, "bash.exe", 0),
                process(11, 10, "chrome.exe", 2),
                process(12, 11, "chrome.exe", 1),
                process(13, 11, "chrome.exe", 1),
            ];
            let mut stopped = largest_command(&seen, &roots, LARGE_COMMAND);
            assert_eq!(stopped[0], 10);
            stopped.sort_unstable();
            assert_eq!(stopped, [10, 11, 12, 13]);
            seen.retain(|process| process.id < 10);
            assert_eq!(largest_command(&seen, &roots, LARGE_COMMAND), [5]);
            seen.retain(|process| process.name != "chrome.exe");
            assert!(largest_command(&seen, &roots, LARGE_COMMAND).is_empty());
        }

        #[test]
        fn a_stopped_command_leaves_its_agent_running() {
            use std::io::Write as _;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            // The bridge starts a harness, which starts a command of two.
            let mut bridge = Command::new("cmd.exe")
                .args(["/D", "/Q"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .expect("starts");
            let group = Group::new().expect("a job");
            assert!(group.admit(ProcessId::new(bridge.id()).expect("a process")));
            let mut input = bridge.stdin.take().expect("piped");
            writeln!(input, "cmd /D /K").expect("the bridge reads");
            writeln!(input, "cmd /D /C ping -n 60 127.0.0.1").expect("the harness reads");
            let count = |name: &str| {
                let inside = group.processes();
                snapshot()
                    .iter()
                    .filter(|process| {
                        inside.contains(&process.id) && process.name.eq_ignore_ascii_case(name)
                    })
                    .count()
            };
            let wait = |pings: usize, shells: usize| {
                (0..100).any(|_| {
                    std::thread::sleep(Duration::from_millis(100));
                    count("ping.exe") == pings && count("cmd.exe") == shells
                })
            };
            let started = wait(1, 3);
            let stopped = group.stop_largest(1);
            let left = wait(0, 2);
            drop(input);
            let _ = bridge.kill();
            let _ = bridge.wait();
            assert!(started && stopped && left);
        }

        #[test]
        fn a_background_process_yields_to_the_person() {
            const CREATE_SUSPENDED: u32 = 0x0000_0004;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut child = Command::new("cmd.exe")
                .args(["/C", "exit"])
                .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
                .spawn()
                .expect("starts");
            let group = Group::new().expect("a job");
            let admitted = group.admit(ProcessId::new(child.id()).expect("a process"));
            // SAFETY: the child's handle is open while `child` lives.
            let priority = unsafe { GetPriorityClass(child.as_raw_handle()) };
            let every_core = allow_all_cores(child.id());
            let inside = group.processes();
            let known = snapshot().iter().any(|process| process.id == child.id());
            let used = memory(child.id());
            let _ = child.kill();
            let _ = child.wait();
            assert!(every_core);
            assert!(admitted);
            assert_eq!(priority, BELOW_NORMAL_PRIORITY_CLASS);
            assert_eq!(inside, HashSet::from([child.id()]));
            assert!(known && used > 0);
        }
    }
}
