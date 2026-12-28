//! refbridge-injector `<pid>` `<dllPath>`: injects `refbridge.dll` into a running x86 process
//! (Gw.exe) via VirtualAllocEx + WriteProcessMemory + CreateRemoteThread(LoadLibraryW).
//!
//! Exit codes: 0 ok, 2 bad args, 3 open process failed, 4 write/alloc failed,
//! 5 LoadLibrary failed/timeout, 6 target validation failed (not 32-bit x86 Gw.exe or query failed).

use std::path::Path;
use std::process::ExitCode;

/// Byte length of a NUL-terminated UTF-16 path buffer, including the terminator.
fn wide_path_byte_len(wide: &[u16]) -> usize {
    wide.len() * std::mem::size_of::<u16>()
}

/// Only Gw.exe may be injected (checked against the full image path reported by Windows).
fn is_gw_image_name(image_path: &str) -> bool {
    Path::new(image_path)
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.eq_ignore_ascii_case("Gw.exe"))
        .unwrap_or(false)
}

/// A remote path buffer may only be released when no remote thread exists or the thread exited.
fn should_free_remote_buffer(thread_created: bool, thread_exited: bool) -> bool {
    !thread_created || thread_exited
}

fn parse_args(args: &[String]) -> Result<(u32, String), String> {
    if args.len() != 2 {
        return Err("usage: refbridge-injector <pid> <dllPath>".into());
    }
    let pid = args[0]
        .trim()
        .parse::<u32>()
        .ok()
        .filter(|p| *p > 0)
        .ok_or_else(|| format!("invalid pid: {}", args[0]))?;
    let dll_path = args[1].trim().to_string();
    if dll_path.is_empty() {
        return Err("dll path must not be empty".into());
    }
    Ok((pid, dll_path))
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    type Handle = *mut c_void;
    type Bool = i32;

    const PROCESS_CREATE_THREAD: u32 = 0x0002;
    const PROCESS_VM_OPERATION: u32 = 0x0008;
    const PROCESS_VM_WRITE: u32 = 0x0020;
    const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MEM_COMMIT: u32 = 0x1000;
    const MEM_RESERVE: u32 = 0x2000;
    const MEM_RELEASE: u32 = 0x8000;
    const PAGE_READWRITE: u32 = 0x04;
    const WAIT_OBJECT_0: u32 = 0x0000_0000;
    const WAIT_TIMEOUT: u32 = 0x0000_0102;
    const IMAGE_FILE_MACHINE_I386: u16 = 0x014c;
    const PROCESSOR_ARCHITECTURE_INTEL: u16 = 0;

    #[repr(C)]
    struct SystemInfo {
        processor_architecture: u16,
        reserved: u16,
        page_size: u32,
        minimum_application_address: *mut c_void,
        maximum_application_address: *mut c_void,
        active_processor_mask: usize,
        number_of_processors: u32,
        processor_type: u32,
        allocation_granularity: u32,
        processor_level: u16,
        processor_revision: u16,
    }

    type FnIsWow64Process2 = unsafe extern "system" fn(Handle, *mut u16, *mut u16) -> Bool;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: Bool, dwProcessId: u32) -> Handle;
        fn CloseHandle(hObject: Handle) -> Bool;
        fn VirtualAllocEx(
            hProcess: Handle,
            lpAddress: *mut c_void,
            dwSize: usize,
            flAllocationType: u32,
            flProtect: u32,
        ) -> *mut c_void;
        fn VirtualFreeEx(
            hProcess: Handle,
            lpAddress: *mut c_void,
            dwSize: usize,
            dwFreeType: u32,
        ) -> Bool;
        fn WriteProcessMemory(
            hProcess: Handle,
            lpBaseAddress: *mut c_void,
            lpBuffer: *const c_void,
            nSize: usize,
            lpNumberOfBytesWritten: *mut usize,
        ) -> Bool;
        fn CreateRemoteThread(
            hProcess: Handle,
            lpThreadAttributes: *mut c_void,
            dwStackSize: usize,
            lpStartAddress: *mut c_void,
            lpParameter: *mut c_void,
            dwCreationFlags: u32,
            lpThreadId: *mut u32,
        ) -> Handle;
        fn WaitForSingleObject(hHandle: Handle, dwMilliseconds: u32) -> u32;
        fn GetExitCodeThread(hThread: Handle, lpExitCode: *mut u32) -> Bool;
        fn GetModuleHandleW(lpModuleName: *const u16) -> Handle;
        fn GetProcAddress(hModule: Handle, lpProcName: *const u8) -> *mut c_void;
        fn GetNativeSystemInfo(lpSystemInfo: *mut SystemInfo);
        fn IsWow64Process(hProcess: Handle, Wow64Process: *mut Bool) -> Bool;
        fn QueryFullProcessImageNameW(
            hProcess: Handle,
            dwFlags: u32,
            lpExeName: *mut u16,
            lpdwSize: *mut u32,
        ) -> Bool;
    }

    fn wide_null(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
    }

    fn last_error_code() -> i32 {
        std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
    }

    /// Reject non-x86 targets and anything whose image is not `Gw.exe`.
    unsafe fn verify_target(process: Handle, pid: u32) -> Result<(), (u8, String)> {
        let kernel32_name: Vec<u16> = "kernel32.dll".encode_utf16().chain(std::iter::once(0)).collect();
        let kernel32 = GetModuleHandleW(kernel32_name.as_ptr());
        let is_wow64_process_2 = if kernel32.is_null() {
            None
        } else {
            let ptr = GetProcAddress(kernel32, b"IsWow64Process2\0".as_ptr());
            if ptr.is_null() {
                None
            } else {
                Some(std::mem::transmute::<*mut c_void, FnIsWow64Process2>(ptr))
            }
        };
        let is_x86 = if let Some(f) = is_wow64_process_2 {
            let mut process_machine = 0u16;
            let mut native_machine = 0u16;
            if f(process, &mut process_machine, &mut native_machine) == 0 {
                return Err((
                    6,
                    format!("could not query target architecture for pid {} (error {})", pid, last_error_code()),
                ));
            }
            if native_machine == IMAGE_FILE_MACHINE_I386 {
                true // 32-bit Windows: any process is x86
            } else {
                process_machine == IMAGE_FILE_MACHINE_I386
            }
        } else {
            let mut info: SystemInfo = std::mem::zeroed();
            GetNativeSystemInfo(&mut info);
            if info.processor_architecture == PROCESSOR_ARCHITECTURE_INTEL {
                true
            } else {
                let mut wow64: Bool = 0;
                if IsWow64Process(process, &mut wow64) == 0 {
                    return Err((
                        6,
                        format!("could not query WOW64 status for pid {} (error {})", pid, last_error_code()),
                    ));
                }
                wow64 != 0
            }
        };
        if !is_x86 {
            return Err((6, format!("refusing to inject into pid {}: target is not 32-bit x86 (Gw.exe is x86)", pid)));
        }

        let mut image_buf = vec![0u16; 1024];
        let mut image_len = image_buf.len() as u32;
        if QueryFullProcessImageNameW(process, 0, image_buf.as_mut_ptr(), &mut image_len) == 0 {
            return Err((
                6,
                format!("could not query image name for pid {} (error {})", pid, last_error_code()),
            ));
        }
        let len = (image_len as usize).min(image_buf.len());
        let end = image_buf[..len].iter().position(|&c| c == 0).unwrap_or(len);
        let image_path = String::from_utf16_lossy(&image_buf[..end]);
        if !super::is_gw_image_name(&image_path) {
            return Err((
                6,
                format!("refusing to inject into {}: target image must be Gw.exe", image_path),
            ));
        }
        Ok(())
    }

    pub fn inject(pid: u32, dll_path: &str) -> Result<(), (u8, String)> {
        let dll_wide = wide_null(Path::new(dll_path));
        // Include the trailing NUL terminator in both the allocation and the write: LoadLibraryW
        // reads until the NUL, and an exact page-multiple path must not cross into an uncommitted page.
        let path_bytes = super::wide_path_byte_len(&dll_wide);
        if path_bytes <= std::mem::size_of::<u16>() {
            return Err((2, "empty dll path".into()));
        }

        let access = PROCESS_CREATE_THREAD
            | PROCESS_VM_OPERATION
            | PROCESS_VM_WRITE
            | PROCESS_QUERY_INFORMATION
            | PROCESS_QUERY_LIMITED_INFORMATION;

        unsafe {
            let process = OpenProcess(access, 0, pid);
            if process.is_null() {
                return Err((3, format!("could not open process {} (error {})", pid, last_error_code())));
            }
            let mut result = verify_target(process, pid);
            let mut remote: *mut c_void = std::ptr::null_mut();
            let mut thread: Handle = std::ptr::null_mut();
            let mut thread_created = false;
            let mut thread_exited = false;

            if result.is_ok() {
                remote = VirtualAllocEx(process, std::ptr::null_mut(), path_bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
                if remote.is_null() {
                    result = Err((4, format!("VirtualAllocEx failed (error {})", last_error_code())));
                }
            }

            if result.is_ok() {
                let mut written = 0usize;
                let ok = WriteProcessMemory(process, remote, dll_wide.as_ptr() as *const c_void, path_bytes, &mut written);
                if ok == 0 || written != path_bytes {
                    result = Err((4, format!("WriteProcessMemory failed after {}/{} bytes", written, path_bytes)));
                }
            }

            if result.is_ok() {
                // Resolve LoadLibraryW from kernel32 in our own process; the address is valid in
                // the target process because kernel32 is mapped at the same base for same-bitness
                // Windows processes (target architecture was verified above).
                let kernel32_name: Vec<u16> = "kernel32.dll".encode_utf16().chain(std::iter::once(0)).collect();
                let kernel32 = GetModuleHandleW(kernel32_name.as_ptr());
                #[allow(unused_mut)]
                let mut proc_addr = if kernel32.is_null() {
                    std::ptr::null_mut()
                } else {
                    GetProcAddress(kernel32, b"LoadLibraryW\0".as_ptr())
                };
                if proc_addr.is_null() {
                    // Fall back to the well-known x86 kernel32 export when GetProcAddress is blocked.
                    #[cfg(target_arch = "x86")]
                    {
                        extern "system" {
                            fn LoadLibraryW(lpLibFileName: *const u16) -> Handle;
                        }
                        proc_addr = LoadLibraryW as *mut c_void;
                    }
                }
                if proc_addr.is_null() {
                    result = Err((5, "could not resolve LoadLibraryW".into()));
                } else {
                    let mut tid = 0u32;
                    thread = CreateRemoteThread(
                        process,
                        std::ptr::null_mut(),
                        0,
                        proc_addr,
                        remote,
                        0,
                        &mut tid,
                    );
                    if thread.is_null() {
                        result = Err((5, format!("CreateRemoteThread failed (error {})", last_error_code())));
                    } else {
                        thread_created = true;
                    }
                }
            }

            if result.is_ok() && !thread.is_null() {
                let wait = WaitForSingleObject(thread, 5000);
                if wait == WAIT_TIMEOUT {
                    result = Err((5, "timed out waiting for LoadLibraryW (5000 ms)".into()));
                } else if wait != WAIT_OBJECT_0 {
                    result = Err((5, format!("WaitForSingleObject failed ({})", wait)));
                } else {
                    thread_exited = true;
                    let mut exit_code = 0u32;
                    let got = GetExitCodeThread(thread, &mut exit_code);
                    if got == 0 || exit_code == 0 {
                        result = Err((5, "LoadLibraryW failed in target process".into()));
                    }
                }
                let _ = CloseHandle(thread);
            }

            // Never free the remote path buffer while a timed-out remote thread may still read it.
            if !remote.is_null() && super::should_free_remote_buffer(thread_created, thread_exited) {
                let _ = VirtualFreeEx(process, remote, 0, MEM_RELEASE);
            }
            let _ = CloseHandle(process);
            result
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (pid, dll_path) = match parse_args(&args) {
        Ok(v) => v,
        Err(msg) => {
            eprintln!("refbridge-injector: {}", msg);
            return ExitCode::from(2);
        }
    };

    #[cfg(windows)]
    {
        match win::inject(pid, &dll_path) {
            Ok(()) => {
                println!("refbridge-injector: injected {} into pid {}", dll_path, pid);
                ExitCode::SUCCESS
            }
            Err((code, message)) => {
                eprintln!("refbridge-injector: {}", message);
                ExitCode::from(code)
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, dll_path);
        eprintln!("refbridge-injector: only supported on Windows");
        ExitCode::from(5)
    }
}

#[cfg(test)]
mod tests {
    use super::{is_gw_image_name, parse_args, should_free_remote_buffer, wide_path_byte_len};

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn wide_path_allocation_includes_nul_terminator() {
        let wide: Vec<u16> = "C:\\bridge\\refbridge.dll\0".encode_utf16().collect();
        assert_eq!(wide.len(), "C:\\bridge\\refbridge.dll".len() + 1);
        assert_eq!(wide_path_byte_len(&wide), (wide.len()) * 2);
        // 2047 chars + NUL = 2048 UTF-16 units = exactly one 4096-byte page; including the NUL
        // means LoadLibraryW never reads past the committed allocation at that boundary.
        let page_path = vec![b'a' as u16; 2047].into_iter().chain(std::iter::once(0)).collect::<Vec<u16>>();
        assert_eq!(wide_path_byte_len(&page_path), 4096);
        // Empty wide string with only NUL is rejected by the injector's min-length check.
        assert_eq!(wide_path_byte_len(&[0u16]), 2);
    }

    #[test]
    fn only_gw_exe_image_is_accepted() {
        assert!(is_gw_image_name("C:\\Games\\Guild Wars\\Gw.exe"));
        assert!(is_gw_image_name("c:\\games\\gw.exe"));
        assert!(is_gw_image_name("Gw.exe"));
        assert!(!is_gw_image_name("C:\\Windows\\System32\\notepad.exe"));
        assert!(!is_gw_image_name("C:\\Games\\Gw.exe.bak"));
        assert!(!is_gw_image_name(""));
    }

    #[test]
    fn remote_buffer_is_kept_when_remote_thread_may_still_run() {
        assert!(should_free_remote_buffer(false, false)); // no thread created
        assert!(should_free_remote_buffer(true, true)); // thread exited
        assert!(!should_free_remote_buffer(true, false)); // timeout / wait failure: leak on purpose
    }

    #[test]
    fn parses_valid_pid_and_path() {
        assert_eq!(
            parse_args(&args(&["1234", "C:\\Game\\bridge\\refbridge.dll"])).unwrap(),
            (1234, "C:\\Game\\bridge\\refbridge.dll".into())
        );
        assert_eq!(parse_args(&args(&[" 42 ", " dll "])).unwrap(), (42, "dll".into()));
    }

    #[test]
    fn rejects_bad_args() {
        assert!(parse_args(&args(&[])).is_err());
        assert!(parse_args(&args(&["1234"])).is_err());
        assert!(parse_args(&args(&["abc", "x.dll"])).is_err());
        assert!(parse_args(&args(&["0", "x.dll"])).is_err());
        assert!(parse_args(&args(&["-5", "x.dll"])).is_err());
        assert!(parse_args(&args(&["1234", "   "])).is_err());
        assert!(parse_args(&args(&["1", "a.dll", "extra"])).is_err());
    }
}
