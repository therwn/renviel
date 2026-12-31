//! Keeps the computer from idle-sleeping while a turn runs (Settings →
//! Notifications → "Keep the computer awake while agents work",
//! `Settings.keep_awake`, on by default). A run of any kind counts: a person's
//! turn, a second opinion, a scheduled task's or the goal loop's turns (they
//! are all entries of the running map). The display may still sleep, and a
//! closed laptop lid still sleeps.
//!
//! One watcher thread looks at the running map every few seconds and holds a
//! single assertion while it is wanted:
//! - macOS: `IOPMAssertionCreateWithName(PreventUserIdleSystemSleep)` (IOKit),
//!   released with `IOPMAssertionRelease`.
//! - Windows: `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`,
//!   which belongs to the calling thread, so the same watcher thread sets it
//!   and clears it.

use std::time::Duration;

/// how often the watcher looks (an idle-sleep timer is minutes long)
const EVERY: Duration = Duration::from_secs(5);

/// Is an assertion wanted now? `quiet` entries (an undo's claim) are no work.
pub fn wanted(enabled: bool, busy: usize) -> bool {
    enabled && busy > 0
}

/// Starts the watcher. `busy` counts what runs, `enabled` reads the setting.
pub fn start(busy: impl Fn() -> usize + Send + 'static, enabled: impl Fn() -> bool + Send + 'static) {
    std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(move || {
            let mut held: Option<os::Hold> = None;
            loop {
                let want = wanted(enabled(), busy());
                if want && held.is_none() {
                    held = os::Hold::take();
                } else if !want {
                    held = None;
                }
                std::thread::sleep(EVERY);
            }
        })
        .ok();
}

#[cfg(target_os = "macos")]
mod os {
    use std::ffi::{c_char, c_void, CString};

    type CFStringRef = *const c_void;
    const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
    const LEVEL_ON: u32 = 255; // kIOPMAssertionLevelOn

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(alloc: *const c_void, s: *const c_char, enc: u32) -> CFStringRef;
        fn CFRelease(cf: *const c_void);
    }
    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(kind: CFStringRef, level: u32, name: CFStringRef, id: *mut u32) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }

    fn cf(s: &str) -> CFStringRef {
        let c = CString::new(s).unwrap_or_default();
        // SAFETY: a valid NUL-terminated UTF-8 string; null allocator = default
        unsafe { CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8) }
    }

    pub struct Hold(u32);

    impl Hold {
        pub fn take() -> Option<Hold> {
            let kind = cf("PreventUserIdleSystemSleep");
            let name = cf("Renviel: an agent is working");
            if kind.is_null() || name.is_null() {
                return None;
            }
            let mut id = 0u32;
            // SAFETY: both CFStrings are live until released below; `id` is ours
            let ok = unsafe { IOPMAssertionCreateWithName(kind, LEVEL_ON, name, &mut id) } == 0;
            // SAFETY: created above, released once
            unsafe {
                CFRelease(kind);
                CFRelease(name);
            }
            ok.then_some(Hold(id))
        }
    }

    impl Drop for Hold {
        fn drop(&mut self) {
            // SAFETY: an id IOPMAssertionCreateWithName gave us, released once
            unsafe {
                IOPMAssertionRelease(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod os {
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};

    /// held by the watcher thread itself: the state is per thread
    pub struct Hold;

    impl Hold {
        pub fn take() -> Option<Hold> {
            // SAFETY: plain flags for the calling thread
            let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            (prev != 0).then_some(Hold)
        }
    }

    impl Drop for Hold {
        fn drop(&mut self) {
            // SAFETY: clears what take() set on this same thread
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod os {
    pub struct Hold;
    impl Hold {
        pub fn take() -> Option<Hold> {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wanted_only_while_something_runs_and_the_setting_is_on() {
        assert!(wanted(true, 1));
        assert!(!wanted(true, 0));
        assert!(!wanted(false, 3));
    }

    /// The real assertion on this machine: taken, visible to the system, then
    /// released. macOS only (`pmset -g assertions` lists it while held). Only
    /// this process's own line counts: a Renviel at work on the same Mac holds
    /// one under the same name.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_assertion_is_taken_and_released() {
        let listed = || {
            let out = std::process::Command::new("/usr/bin/pmset").args(["-g", "assertions"]).output().unwrap();
            let own = format!("pid {}(", std::process::id());
            String::from_utf8_lossy(&out.stdout).lines().any(|l| l.contains(&own) && l.contains("Renviel: an agent is working"))
        };
        let hold = os::Hold::take().expect("assertion");
        assert!(listed(), "held assertion not listed");
        drop(hold);
        assert!(!listed(), "released assertion still listed");
    }
}
