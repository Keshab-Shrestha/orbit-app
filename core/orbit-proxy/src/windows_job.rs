use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::System::JobObjects::*;

pub fn attach(child: &tokio::process::Child) -> std::io::Result<OwnedHandle> {
    let process = child.raw_handle().ok_or_else(|| std::io::Error::other("sidecar exited"))?;
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the child owns its live process handle, limits lives through the call,
    // and the unnamed, non-inheritable job handle is owned exactly once.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0 || AssignProcessToJobObject(job.as_raw_handle(), process) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }
}
