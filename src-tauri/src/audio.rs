// Audio capture state + commands (microphone via cpal, system audio via WASAPI
// loopback on Windows or cpal output devices elsewhere).

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

use crate::config::AppConfig;

// ---------------------------------------------------------------------
// Sleep Prevention (Platform-specific)
// ---------------------------------------------------------------------

/// Enable sleep prevention (Windows implementation)
#[cfg(windows)]
fn enable_sleep_prevention() -> Result<(), String> {
    use winapi::um::winbase::SetThreadExecutionState;

    const ES_CONTINUOUS: u32 = 0x80000000;
    const ES_SYSTEM_REQUIRED: u32 = 0x00000001;
    const ES_DISPLAY_REQUIRED: u32 = 0x00000002;

    let result = unsafe {
        SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
    };
    if result == 0 {
        return Err("Failed to set thread execution state".to_string());
    }
    log::info!("Sleep prevention enabled (Windows)");
    Ok(())
}

/// Disable sleep prevention (Windows implementation)
#[cfg(windows)]
fn disable_sleep_prevention() -> Result<(), String> {
    use winapi::um::winbase::SetThreadExecutionState;

    const ES_CONTINUOUS: u32 = 0x80000000;
    let result = unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    if result == 0 {
        return Err("Failed to clear thread execution state".to_string());
    }
    log::info!("Sleep prevention disabled (Windows)");
    Ok(())
}

/// Enable sleep prevention (macOS placeholder)
#[cfg(target_os = "macos")]
fn enable_sleep_prevention() -> Result<(), String> {
    log::info!("Sleep prevention enabled (macOS) - placeholder");
    Ok(())
}

/// Disable sleep prevention (macOS placeholder)
#[cfg(target_os = "macos")]
fn disable_sleep_prevention() -> Result<(), String> {
    log::info!("Sleep prevention disabled (macOS) - placeholder");
    Ok(())
}

/// Enable sleep prevention (Linux/other - no-op)
#[cfg(not(any(windows, target_os = "macos")))]
fn enable_sleep_prevention() -> Result<(), String> {
    log::info!("Sleep prevention not implemented for this platform");
    Ok(())
}

/// Disable sleep prevention (Linux/other - no-op)
#[cfg(not(any(windows, target_os = "macos")))]
fn disable_sleep_prevention() -> Result<(), String> {
    log::info!("Sleep prevention not implemented for this platform");
    Ok(())
}

#[derive(Clone, serde::Serialize, serde::Deserialize, Debug)]
pub struct AudioChunk {
    /// Base64-encoded little-endian f32 sample bytes. Base64 is ~4x smaller on
    /// the JSON IPC wire than a JSON array of byte numbers (the old shape made
    /// 200 events/sec flood the webview and slowed transcription badly).
    pub data: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub source: String, // "mic" or "system"
}

/// Accumulates raw PCM bytes and releases ~50ms batches so the IPC event rate
/// stays low (~20/sec per source) without adding noticeable latency.
pub(crate) struct AudioBatcher {
    pending: Vec<u8>,
    threshold: usize,
}

impl AudioBatcher {
    pub(crate) fn new(sample_rate: u32, channels: u16) -> Self {
        let frames_per_50ms = (sample_rate / 20).max(1) as usize;
        let threshold = frames_per_50ms * (channels.max(1) as usize) * 4;
        Self {
            pending: Vec::with_capacity(threshold * 2),
            threshold,
        }
    }

    pub(crate) fn push(&mut self, bytes: &[u8]) -> Option<Vec<u8>> {
        self.pending.extend_from_slice(bytes);
        if self.pending.len() >= self.threshold {
            Some(std::mem::take(&mut self.pending))
        } else {
            None
        }
    }

    pub(crate) fn flush(&mut self) -> Option<Vec<u8>> {
        if self.pending.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut self.pending))
        }
    }
}

/// State for dual audio capture.
pub struct AudioState {
    mic_stream: Mutex<Option<Stream>>,
    system_stream: Mutex<Option<Stream>>,
    /// Shared stop signal read by capture callbacks/threads.
    is_recording: Arc<AtomicBool>,
    capture_mode: Mutex<String>, // "mic", "system", "dual"
    pub config: Mutex<AppConfig>,
    #[cfg(windows)]
    wasapi_loopback_handle: Mutex<Option<crate::wasapi_loopback::WasiLoopbackHandle>>,
}

impl AudioState {
    pub fn new() -> Self {
        Self {
            mic_stream: Mutex::new(None),
            system_stream: Mutex::new(None),
            is_recording: Arc::new(AtomicBool::new(false)),
            capture_mode: Mutex::new(String::new()),
            config: Mutex::new(AppConfig::default()),
            #[cfg(windows)]
            wasapi_loopback_handle: Mutex::new(None),
        }
    }
}

// Safe wrapper for Stream since cpal Stream is not Send/Sync.
unsafe impl Send for AudioState {}
unsafe impl Sync for AudioState {}

/// Resets `is_recording` on any early error path; call `commit()` once the
/// capture is fully started so a failed start never leaves the flag stuck.
struct RecordingGuard {
    flag: Arc<AtomicBool>,
    committed: bool,
}

impl RecordingGuard {
    fn begin(state: &AudioState) -> Result<Self, String> {
        state
            .is_recording
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| "Already recording".to_string())?;
        Ok(Self {
            flag: state.is_recording.clone(),
            committed: false,
        })
    }

    fn commit(mut self) {
        self.committed = true;
    }
}

impl Drop for RecordingGuard {
    fn drop(&mut self) {
        if !self.committed {
            self.flag.store(false, Ordering::SeqCst);
        }
    }
}

// ---------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------

#[tauri::command]
pub fn get_audio_devices() -> Result<Vec<(String, String)>, String> {
    let host = cpal::default_host();
    let devices: Vec<(String, String)> = host
        .input_devices()
        .map_err(|e| e.to_string())?
        .filter_map(|d| d.name().ok())
        .map(|name| (name.clone(), name))
        .collect();
    Ok(devices)
}

#[tauri::command]
#[cfg(not(windows))]
pub fn get_system_audio_devices() -> Result<Vec<(String, String)>, String> {
    let host = cpal::default_host();
    let devices: Vec<(String, String)> = host
        .output_devices()
        .map_err(|e| e.to_string())?
        .filter_map(|d| d.name().ok())
        .map(|name| (name.clone(), name))
        .collect();
    Ok(devices)
}

#[tauri::command]
#[cfg(windows)]
pub fn get_system_audio_devices() -> Result<Vec<(String, String)>, String> {
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;

    let host = cpal::default_host();
    let cpal_names: Vec<String> = host
        .output_devices()
        .map_err(|e| e.to_string())?
        .filter_map(|d| d.name().ok())
        .collect();

    unsafe fn enumerate(cpal_names: &[String]) -> Result<Vec<(String, String)>, String> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        let collection = enumerator
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .map_err(|e| format!("Failed to enumerate audio endpoints: {}", e))?;
        let count = collection
            .GetCount()
            .map_err(|e| format!("Failed to get device count: {}", e))?;

        let mut devices = Vec::new();
        for index in 0..count {
            let Ok(device) = collection.Item(index) else {
                continue;
            };
            let Ok(id) = device.GetId() else {
                continue;
            };
            let device_id = id.to_string().unwrap_or_else(|_| format!("Device {}", index));
            let friendly_name = cpal_names
                .get(index as usize)
                .cloned()
                .unwrap_or_else(|| format!("Speaker {}", index + 1));
            log::debug!("WASAPI: Found device '{}' - ID: {}", friendly_name, device_id);
            devices.push((device_id, friendly_name));
        }
        Ok(devices)
    }

    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let result = unsafe { enumerate(&cpal_names) };
    if com.is_ok() {
        unsafe { CoUninitialize() };
    }
    result
}

// ---------------------------------------------------------------------
// Stream building
// ---------------------------------------------------------------------

pub(crate) fn emit_audio_chunk(
    app: &AppHandle,
    source: &str,
    sample_rate: u32,
    channels: u16,
    pcm_bytes: Vec<u8>,
) {
    let _ = app.emit(
        "audio-chunk",
        AudioChunk {
            data: B64.encode(&pcm_bytes),
            sample_rate,
            channels,
            source: source.to_string(),
        },
    );
}

fn f32_to_le_bytes(data: &[f32]) -> Vec<u8> {
    data.iter().flat_map(|sample| sample.to_le_bytes()).collect()
}

/// Helper to build an audio stream for a device. Output is always little-endian
/// f32 samples (the WASAPI loopback convention consumed by the JS capture hook).
fn build_audio_stream(
    device: &cpal::Device,
    is_input: bool,
    is_recording: Arc<AtomicBool>,
    app_handle: AppHandle,
    source_name: String,
) -> Result<Stream, String> {
    let config: cpal::SupportedStreamConfig = if is_input {
        device.default_input_config().map_err(|e| e.to_string())?
    } else {
        device.default_output_config().map_err(|e| e.to_string())?
    };

    let stream_config: StreamConfig = config.clone().into();
    let sample_rate = config.sample_rate().0;
    let channels = config.channels();

    let make_err = |app: AppHandle, source: String, rec: Arc<AtomicBool>| {
        move |err: cpal::StreamError| {
            log::error!("Audio stream error for {}: {}", source, err);
            rec.store(false, Ordering::SeqCst);
            let _ = app.emit("audio-error", format!("{}: {}", source, err));
        }
    };

    let frame_counter = Arc::new(AtomicU64::new(0));

    let stream = match config.sample_format() {
        SampleFormat::F32 => {
            let counter = frame_counter.clone();
            let app_cb = app_handle.clone();
            let source_cb = source_name.clone();
            let rec_data = is_recording.clone();
            let mut batcher = AudioBatcher::new(sample_rate, channels);
            device.build_input_stream(
                &stream_config,
                move |data: &[f32], _: &_| {
                    if !rec_data.load(Ordering::SeqCst) {
                        return;
                    }
                    let count = counter.fetch_add(1, Ordering::SeqCst);
                    if count % 1000 == 0 {
                        log::debug!(
                            "cpal: audio-chunk event, bytes: {}, sample_rate: {}, channels: {}",
                            data.len() * 4,
                            sample_rate,
                            channels
                        );
                    }
                    if let Some(batch) = batcher.push(&f32_to_le_bytes(data)) {
                        emit_audio_chunk(&app_cb, &source_cb, sample_rate, channels, batch);
                    }
                },
                make_err(app_handle.clone(), source_name.clone(), is_recording.clone()),
                None,
            )
        }
        SampleFormat::I16 => {
            let counter = frame_counter.clone();
            let app_cb = app_handle.clone();
            let source_cb = source_name.clone();
            let rec_data = is_recording.clone();
            let mut batcher = AudioBatcher::new(sample_rate, channels);
            device.build_input_stream(
                &stream_config,
                move |data: &[i16], _: &_| {
                    if !rec_data.load(Ordering::SeqCst) {
                        return;
                    }
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&sample| sample as f32 / 32768.0)
                        .collect();
                    let count = counter.fetch_add(1, Ordering::SeqCst);
                    if count % 1000 == 0 {
                        log::debug!(
                            "cpal: audio-chunk event, bytes: {}, sample_rate: {}, channels: {}",
                            f32_data.len() * 4,
                            sample_rate,
                            channels
                        );
                    }
                    if let Some(batch) = batcher.push(&f32_to_le_bytes(&f32_data)) {
                        emit_audio_chunk(&app_cb, &source_cb, sample_rate, channels, batch);
                    }
                },
                make_err(app_handle.clone(), source_name.clone(), is_recording.clone()),
                None,
            )
        }
        _ => return Err("Unsupported sample format".to_string()),
    }
    .map_err(|e| e.to_string())?;

    Ok(stream)
}

fn select_input_device(
    host: &cpal::Host,
    device_name: &Option<String>,
) -> Result<cpal::Device, String> {
    match device_name {
        Some(name) => host
            .input_devices()
            .map_err(|e| e.to_string())?
            .find(|d| d.name().as_ref().map(|n| n == name).unwrap_or(false))
            .ok_or_else(|| "Device not found".to_string()),
        None => host
            .default_input_device()
            .ok_or_else(|| "No default input device".to_string()),
    }
}

// ---------------------------------------------------------------------
// Capture commands
// ---------------------------------------------------------------------

#[tauri::command]
pub async fn start_audio_capture(
    app: AppHandle,
    device_name: Option<String>,
    is_system_audio: bool,
) -> Result<(), String> {
    let state = app.state::<AudioState>();
    let guard = RecordingGuard::begin(&state)?;

    log::info!(
        "Starting audio capture: is_system_audio={}, device_name={:?}",
        is_system_audio,
        device_name
    );

    let is_recording = state.is_recording.clone();

    // For system audio on Windows, use WASAPI loopback.
    #[cfg(windows)]
    if is_system_audio {
        log::info!("Using WASAPI loopback for Windows system audio capture");
        let loopback = crate::wasapi_loopback::WasapiLoopbackCapture::new(device_name)
            .map_err(|e| format!("Failed to create loopback capture: {}", e))?;
        let handle = loopback
            .start_loopback_capture(is_recording, app.clone())
            .map_err(|e| format!("Failed to start loopback capture: {}", e))?;

        *state
            .wasapi_loopback_handle
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(handle);
        *state.capture_mode.lock().unwrap_or_else(|e| e.into_inner()) = "system".to_string();

        if let Err(e) = enable_sleep_prevention() {
            log::warn!("Failed to enable sleep prevention: {}", e);
        }
        guard.commit();
        log::info!("WASAPI loopback capture started successfully");
        return Ok(());
    }

    // Microphone (or non-Windows system audio fallback).
    let host = cpal::default_host();
    let device = if is_system_audio {
        log::info!("Selecting default output device for system audio (loopback)");
        let dev = host
            .default_output_device()
            .ok_or_else(|| "No default output device for system audio capture".to_string())?;
        log::info!("Selected output device: {:?}", dev.name());
        dev
    } else {
        let dev = select_input_device(&host, &device_name)?;
        log::info!("Device selected: {:?}", dev.name());
        dev
    };

    let stream = build_audio_stream(
        &device,
        !is_system_audio,
        is_recording,
        app.clone(),
        if is_system_audio { "system" } else { "mic" }.to_string(),
    )?;
    stream
        .play()
        .map_err(|e| format!("Failed to start stream: {}", e))?;

    *state.mic_stream.lock().unwrap_or_else(|e| e.into_inner()) = Some(stream);
    *state.capture_mode.lock().unwrap_or_else(|e| e.into_inner()) =
        if is_system_audio { "system" } else { "mic" }.to_string();

    if let Err(e) = enable_sleep_prevention() {
        log::warn!("Failed to enable sleep prevention: {}", e);
    }
    guard.commit();
    log::info!("Audio stream started successfully");
    Ok(())
}

#[tauri::command]
pub async fn start_dual_audio_capture(
    app: AppHandle,
    mic_device: Option<String>,
    system_device: Option<String>,
) -> Result<(), String> {
    let state = app.state::<AudioState>();
    let guard = RecordingGuard::begin(&state)?;

    let host = cpal::default_host();
    let is_recording = state.is_recording.clone();

    let mic = select_input_device(&host, &mic_device)
        .map_err(|e| if e == "Device not found" { "Microphone device not found".to_string() } else { e })?;
    let mic_stream = build_audio_stream(
        &mic,
        true,
        is_recording.clone(),
        app.clone(),
        "mic".to_string(),
    )?;
    mic_stream.play().map_err(|e| e.to_string())?;

    // For system audio on Windows, use WASAPI loopback.
    #[cfg(windows)]
    {
        log::info!("Using WASAPI loopback for Windows system audio capture (dual mode)");
        let loopback = crate::wasapi_loopback::WasapiLoopbackCapture::new(system_device)
            .map_err(|e| format!("Failed to create loopback capture: {}", e))?;
        let handle = match loopback.start_loopback_capture(is_recording, app.clone()) {
            Ok(handle) => handle,
            Err(e) => {
                // Don't leave the mic stream running after a partial dual start.
                let _ = mic_stream.pause();
                return Err(format!("Failed to start loopback capture: {}", e));
            }
        };

        *state.mic_stream.lock().unwrap_or_else(|e| e.into_inner()) = Some(mic_stream);
        *state
            .wasapi_loopback_handle
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(handle);
        *state.capture_mode.lock().unwrap_or_else(|e| e.into_inner()) = "dual".to_string();

        if let Err(e) = enable_sleep_prevention() {
            log::warn!("Failed to enable sleep prevention: {}", e);
        }
        guard.commit();
        log::info!("Dual audio capture started (mic + WASAPI loopback)");
        return Ok(());
    }

    // Non-Windows: cpal output device (may not support true loopback).
    #[cfg(not(windows))]
    {
        let system = match &system_device {
            Some(name) => host
                .output_devices()
                .map_err(|e| e.to_string())?
                .find(|d| d.name().as_ref().map(|n| n == name).unwrap_or(false))
                .ok_or_else(|| "System audio device not found".to_string())?,
            None => host
                .default_output_device()
                .ok_or_else(|| "No default output device".to_string())?,
        };
        let system_stream = build_audio_stream(
            &system,
            false,
            is_recording,
            app.clone(),
            "system".to_string(),
        )?;
        system_stream.play().map_err(|e| e.to_string())?;

        *state.mic_stream.lock().unwrap_or_else(|e| e.into_inner()) = Some(mic_stream);
        *state.system_stream.lock().unwrap_or_else(|e| e.into_inner()) = Some(system_stream);
        *state.capture_mode.lock().unwrap_or_else(|e| e.into_inner()) = "dual".to_string();

        if let Err(e) = enable_sleep_prevention() {
            log::warn!("Failed to enable sleep prevention: {}", e);
        }
        guard.commit();
        return Ok(());
    }
}

#[tauri::command]
pub async fn stop_audio_capture(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AudioState>();
    state.is_recording.store(false, Ordering::SeqCst);
    *state.mic_stream.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *state.system_stream.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *state.capture_mode.lock().unwrap_or_else(|e| e.into_inner()) = String::new();

    #[cfg(windows)]
    {
        let handle = state
            .wasapi_loopback_handle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(mut handle) = handle {
            log::info!("Stopping WASAPI loopback capture");
            handle.stop();
        }
    }

    if let Err(e) = disable_sleep_prevention() {
        log::warn!("Failed to disable sleep prevention: {}", e);
    }

    Ok(())
}

#[tauri::command]
pub fn is_recording(app: AppHandle) -> bool {
    let state = app.state::<AudioState>();
    state.is_recording.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn get_capture_mode(app: AppHandle) -> String {
    let state = app.state::<AudioState>();
    let mode = state
        .capture_mode
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    mode
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recording_guard_resets_flag_when_start_fails() {
        let state = AudioState::new();
        {
            let _guard = RecordingGuard::begin(&state).expect("first begin");
            assert!(state.is_recording.load(Ordering::SeqCst));
            // Dropped without commit -> flag must reset so a retry can start.
        }
        assert!(!state.is_recording.load(Ordering::SeqCst));
        assert!(RecordingGuard::begin(&state).is_ok());
    }

    #[test]
    fn recording_guard_rejects_concurrent_start() {
        let state = AudioState::new();
        let _guard = RecordingGuard::begin(&state).expect("first begin");
        assert_eq!(RecordingGuard::begin(&state).err().as_deref(), Some("Already recording"));
    }

    #[test]
    fn audio_batcher_accumulates_to_50ms_batches() {
        // 48kHz mono f32: 50ms = 2400 frames * 4 bytes = 9600 bytes.
        let mut batcher = AudioBatcher::new(48_000, 1);
        assert!(batcher.push(&vec![0u8; 4800]).is_none());
        let batch = batcher.push(&vec![1u8; 4800]).expect("second push crosses threshold");
        assert_eq!(batch.len(), 9600);

        // Leftover flushes explicitly.
        assert!(batcher.push(&vec![2u8; 100]).is_none());
        assert_eq!(batcher.flush().map(|b| b.len()), Some(100));
        assert!(batcher.flush().is_none());
    }
}
