// Windows call detection (anarlog borrow, MIT): polls WASAPI capture
// sessions and reports which apps are currently using a microphone. It never
// captures audio itself — the frontend only shows a "start recording?" prompt.
//
// Polling happens on its own MTA thread; our own process id is excluded so
// active capture never prompts against itself.

use std::time::Duration;

use tauri::{AppHandle, Emitter};
use windows::core::{Interface, PWSTR};
use windows::Win32::Foundation::{CloseHandle, S_OK};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

const POLL_INTERVAL: Duration = Duration::from_millis(2000);
pub const CALL_ACTIVITY_EVENT: &str = "call-activity";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct CallActivityPayload {
    pub apps: Vec<String>,
}

/// Turn a process path (`C:\...\Zoom.exe`) or bare name into a display name
/// without directory or `.exe` suffix.
pub fn normalize_process_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return None;
    }
    let base = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    let lowered = base.to_ascii_lowercase();
    let name = if lowered.ends_with(".exe") && base.len() >= 4 {
        &base[..base.len() - 4]
    } else {
        base
    }
    .trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// Sort case-insensitively and de-duplicate app names so event diffs are stable.
pub fn normalize_apps_list(mut apps: Vec<String>) -> Vec<String> {
    apps.retain(|app| !app.trim().is_empty());
    apps.sort_by_key(|app| app.to_ascii_lowercase());
    apps.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    apps
}

fn process_display_name(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        let path = String::from_utf16_lossy(&buffer[..size as usize]);
        normalize_process_name(&path)
    }
}

/// Enumerate capture devices and return the process names with an active
/// microphone session, excluding `self_pid` and the Windows system-sounds
/// session.
fn enumerate_mic_apps(self_pid: u32) -> Result<Vec<String>, String> {
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("failed to create audio device enumerator: {}", e))?;
        let devices = enumerator
            .EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
            .map_err(|e| format!("failed to enumerate capture devices: {}", e))?;
        let device_count = devices.GetCount().map_err(|e| e.to_string())?;

        let mut process_ids: Vec<u32> = Vec::new();
        for device_index in 0..device_count {
            let Ok(device) = devices.Item(device_index) else {
                continue;
            };
            let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                continue;
            };
            let Ok(sessions) = manager.GetSessionEnumerator() else {
                continue;
            };
            let Ok(count) = sessions.GetCount() else {
                continue;
            };
            for session_index in 0..count {
                let Ok(control) = sessions.GetSession(session_index) else {
                    continue;
                };
                let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                if control2.IsSystemSoundsSession() == S_OK {
                    continue;
                }
                let active = matches!(
                    control2.GetState(),
                    Ok(state) if state == AudioSessionStateActive
                );
                if !active {
                    continue;
                }
                if let Ok(pid) = control2.GetProcessId() {
                    if pid != 0 && pid != self_pid {
                        process_ids.push(pid);
                    }
                }
            }
        }

        process_ids.sort_unstable();
        process_ids.dedup();

        let mut apps: Vec<String> = process_ids
            .into_iter()
            .filter_map(process_display_name)
            .collect();
        Ok(normalize_apps_list(std::mem::take(&mut apps)))
    }
}

/// Start the background mic-usage poller. Emits `call-activity` with the full
/// `{ apps }` list whenever it changes (empty list = no call app using a mic).
pub fn spawn_call_detector(app: AppHandle) {
    let spawn_result = std::thread::Builder::new()
        .name("call-detector".to_string())
        .spawn(move || {
            // The thread lives for the process lifetime, so COM stays
            // initialized here without a matching CoUninitialize.
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let self_pid = std::process::id();
            let mut current: Vec<String> = Vec::new();

            loop {
                match enumerate_mic_apps(self_pid) {
                    Ok(next) => {
                        let next = normalize_apps_list(next);
                        if next != current {
                            current = next;
                            let _ = app.emit(
                                CALL_ACTIVITY_EVENT,
                                CallActivityPayload {
                                    apps: current.clone(),
                                },
                            );
                        }
                    }
                    Err(error) => {
                        log::debug!("call detector poll failed: {}", error);
                    }
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        });
    if let Err(error) = spawn_result {
        log::warn!("failed to start call detector: {}", error);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_process_name_strips_path_quotes_and_exe() {
        assert_eq!(
            normalize_process_name(r#""C:\Program Files\Zoom\bin\Zoom.exe""#),
            Some("Zoom".to_string())
        );
        assert_eq!(normalize_process_name("msedge.EXE"), Some("msedge".to_string()));
        assert_eq!(normalize_process_name("Teams"), Some("Teams".to_string()));
        assert_eq!(normalize_process_name("   "), None);
        assert_eq!(normalize_process_name("/Applications/FaceTime.app"), Some("FaceTime.app".to_string()));
    }

    #[test]
    fn normalize_apps_list_sorts_and_deduplicates_case_insensitively() {
        let apps = vec![
            "zoom".to_string(),
            "Teams".to_string(),
            "ZOOM".to_string(),
            "  ".to_string(),
            "Discord".to_string(),
        ];
        assert_eq!(
            normalize_apps_list(apps),
            vec!["Discord".to_string(), "Teams".to_string(), "zoom".to_string()]
        );
    }

    #[test]
    fn enumerate_mic_apps_runs_without_panicking() {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let result = enumerate_mic_apps(std::process::id());
        if hr.is_ok() {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
        if let Ok(apps) = result {
            assert!(apps.iter().all(|app| !app.to_ascii_lowercase().ends_with(".exe")));
        }
    }

    #[test]
    fn payload_serializes_as_apps_object() {
        let json = serde_json::to_string(&CallActivityPayload {
            apps: vec!["Zoom".to_string()],
        })
        .unwrap();
        assert_eq!(json, r#"{"apps":["Zoom"]}"#);
    }
}
