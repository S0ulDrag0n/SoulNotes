// Windows WASAPI Loopback Capture with device selection.
// Captures system audio from a specific (or default) render endpoint and emits
// little-endian f32 `audio-chunk` events — the same contract as the cpal path.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::*;

use crate::audio::{emit_audio_chunk, AudioBatcher};

/// Sample encoding of the device's shared-mode mix format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PcmKind {
    Float32,
    Pcm16,
    Pcm32,
}

/// Determine the mix-format sample encoding from tag/bits-per-sample.
/// Shared-mode mix formats are normally 32-bit float, but 16/32-bit PCM is
/// possible on some drivers — reading it as float would over-read the buffer.
fn pcm_kind_from_format(format_tag: u32, bits_per_sample: u16) -> Result<PcmKind, String> {
    match (format_tag, bits_per_sample) {
        (3, 32) => Ok(PcmKind::Float32),   // WAVE_FORMAT_IEEE_FLOAT
        (1, 16) => Ok(PcmKind::Pcm16),     // WAVE_FORMAT_PCM
        (1, 32) => Ok(PcmKind::Pcm32),     // WAVE_FORMAT_PCM
        (0xFFFE, 32) => Ok(PcmKind::Float32), // WAVE_FORMAT_EXTENSIBLE (float mix)
        (0xFFFE, 16) => Ok(PcmKind::Pcm16),
        _ => Err(format!(
            "Unsupported WASAPI mix format (tag=0x{:04x}, bits={})",
            format_tag, bits_per_sample
        )),
    }
}

/// Convert capture buffer bytes into little-endian f32 bytes.
fn decode_to_f32_bytes(data: &[u8], frames: usize, channels: usize, kind: PcmKind) -> Vec<u8> {
    if channels == 0 || frames == 0 {
        return Vec::new();
    }
    let total_samples = frames.saturating_mul(channels);
    match kind {
        PcmKind::Float32 => {
            let want = total_samples.saturating_mul(4);
            let take = data.len().min(want);
            data[..take].to_vec()
        }
        PcmKind::Pcm16 => {
            let want = total_samples.saturating_mul(2);
            let take = data.len().min(want);
            let mut out = Vec::with_capacity(total_samples * 4);
            for chunk in data[..take].chunks_exact(2) {
                let sample = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0;
                out.extend_from_slice(&sample.to_le_bytes());
            }
            out
        }
        PcmKind::Pcm32 => {
            let want = total_samples.saturating_mul(4);
            let take = data.len().min(want);
            let mut out = Vec::with_capacity(total_samples * 4);
            for chunk in data[..take].chunks_exact(4) {
                let sample = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f32
                    / 2147483648.0;
                out.extend_from_slice(&sample.to_le_bytes());
            }
            out
        }
    }
}

/// Get the device ID from an IMMDevice.
unsafe fn get_device_id(device: &IMMDevice) -> String {
    match device.GetId() {
        Ok(id) => id.to_string().unwrap_or_else(|_| "Unknown Device".to_string()),
        Err(_) => "Unknown Device".to_string(),
    }
}

/// Try to initialize loopback on a specific device.
unsafe fn try_loopback_on_device(
    device: &IMMDevice,
    device_id: &str,
) -> Result<(IAudioClient, IAudioCaptureClient, u32, u16, PcmKind), String> {
    let audio_client: IAudioClient = device
        .Activate::<IAudioClient>(CLSCTX_ALL, None)
        .map_err(|e| format!("Failed to activate audio client: {}", e))?;

    // GetMixFormat allocates with CoTaskMemAlloc; it must be freed by us after
    // Initialize() has copied the format (on both success and failure paths).
    let format_ptr = audio_client
        .GetMixFormat()
        .map_err(|e| format!("Failed to get mix format: {}", e))?;

    let (sample_rate, channels, bits_per_sample, format_tag) = {
        let format_ref = &*format_ptr;
        (
            format_ref.nSamplesPerSec,
            format_ref.nChannels,
            format_ref.wBitsPerSample,
            format_ref.wFormatTag as u32,
        )
    };
    let pcm_kind = match pcm_kind_from_format(format_tag, bits_per_sample) {
        Ok(kind) => kind,
        Err(e) => {
            CoTaskMemFree(Some(format_ptr as *const core::ffi::c_void));
            return Err(format!("Loopback failed on '{}': {}", device_id, e));
        }
    };

    // For shared-mode loopback: buffer_duration MUST be 0 to let Windows choose.
    let init_result = audio_client.Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK,
        0,
        0,
        format_ptr,
        Some(std::ptr::null()),
    );
    CoTaskMemFree(Some(format_ptr as *const core::ffi::c_void));

    match init_result {
        Ok(()) => {
            let capture_client: IAudioCaptureClient = audio_client
                .GetService()
                .map_err(|e| format!("Failed to get capture client: {}", e))?;
            audio_client
                .Start()
                .map_err(|e| format!("Failed to start audio client: {}", e))?;
            Ok((audio_client, capture_client, sample_rate, channels, pcm_kind))
        }
        Err(e) => {
            let error_code = e.code().0 as u32;
            Err(format!(
                "Loopback failed on '{}': {} (0x{:08x})",
                device_id, e, error_code
            ))
        }
    }
}

/// Get a specific device by ID, or the default render device if no ID is provided.
unsafe fn get_device_by_id(device_id: Option<&str>) -> Result<IMMDevice, String> {
    let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        .map_err(|e| format!("Failed to create device enumerator: {}", e))?;

    match device_id {
        Some(id) => {
            let device_collection = enumerator
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                .map_err(|e| format!("Failed to enumerate audio endpoints: {}", e))?;
            let device_count = device_collection
                .GetCount()
                .map_err(|e| format!("Failed to get device count: {}", e))?;
            for index in 0..device_count {
                if let Ok(device) = device_collection.Item(index) {
                    if get_device_id(&device) == id {
                        return Ok(device);
                    }
                }
            }
            Err(format!("Device not found: {}", id))
        }
        None => enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get default audio endpoint: {}", e)),
    }
}

unsafe fn setup_loopback(
    device_id: Option<&str>,
) -> Result<(IMMDevice, IAudioClient, IAudioCaptureClient, u32, u16, PcmKind), String> {
    let device = get_device_by_id(device_id)?;
    let actual_device_id = get_device_id(&device);
    let (audio_client, capture_client, sample_rate, channels, pcm_kind) =
        try_loopback_on_device(&device, &actual_device_id)?;
    Ok((device, audio_client, capture_client, sample_rate, channels, pcm_kind))
}

pub struct WasapiLoopbackCapture {
    device_id: Option<String>,
}

impl WasapiLoopbackCapture {
    pub fn new(device_id: Option<String>) -> Result<Self, String> {
        Ok(Self { device_id })
    }

    /// Start loopback capture on the specified device (or default if None).
    /// Waits for the capture thread to finish COM/device setup so startup
    /// errors are returned to the caller instead of being logged and swallowed.
    pub fn start_loopback_capture(
        &self,
        is_recording: Arc<AtomicBool>,
        app_handle: AppHandle,
    ) -> Result<WasiLoopbackHandle, String> {
        let device_id = self.device_id.clone();
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        let handle = std::thread::spawn(move || {
            let com_hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let com_initialized = com_hr.is_ok();

            let setup = unsafe { setup_loopback(device_id.as_deref()) };
            let (_device, audio_client, capture_client, sample_rate, channels, pcm_kind) =
                match setup {
                    Ok(parts) => parts,
                    Err(e) => {
                        log::error!("WASAPI: {}", e);
                        let _ = ready_tx.send(Err(e));
                        if com_initialized {
                            unsafe { CoUninitialize() };
                        }
                        return;
                    }
                };

            if ready_tx.send(Ok(())).is_err() {
                unsafe {
                    let _ = audio_client.Stop();
                    if com_initialized {
                        CoUninitialize();
                    }
                }
                return;
            }

            let source = "system";
            let mut batcher = AudioBatcher::new(sample_rate, channels);
            while is_recording.load(Ordering::SeqCst) {
                unsafe {
                    let packet_size = capture_client.GetNextPacketSize();
                    match packet_size {
                        Ok(0) => {
                            std::thread::sleep(std::time::Duration::from_millis(1));
                        }
                        Ok(_num_frames_in_packet) => {
                            let mut data_ptr: *mut u8 = std::ptr::null_mut();
                            let mut num_frames_to_read: u32 = 0;
                            let mut flags: u32 = 0;

                            match capture_client.GetBuffer(
                                &mut data_ptr,
                                &mut num_frames_to_read,
                                &mut flags,
                                None,
                                None,
                            ) {
                                Ok(()) => {
                                    if num_frames_to_read > 0 {
                                        let frames = num_frames_to_read as usize;
                                        let channel_count = channels as usize;
                                        let silent = (flags
                                            & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)
                                            != 0;

                                        let bytes = if silent || data_ptr.is_null() {
                                            vec![0u8; frames * channel_count * 4]
                                        } else {
                                            let bytes_per_sample =
                                                match pcm_kind {
                                                    PcmKind::Float32 | PcmKind::Pcm32 => 4,
                                                    PcmKind::Pcm16 => 2,
                                                };
                                            let data_size = frames
                                                * channel_count
                                                * bytes_per_sample;
                                            let audio_data = std::slice::from_raw_parts(
                                                data_ptr,
                                                data_size,
                                            );
                                            decode_to_f32_bytes(
                                                audio_data,
                                                frames,
                                                channel_count,
                                                pcm_kind,
                                            )
                                        };

                                        if let Some(batch) = batcher.push(&bytes) {
                                            emit_audio_chunk(
                                                &app_handle,
                                                source,
                                                sample_rate,
                                                channels,
                                                batch,
                                            );
                                        }
                                    }
                                    let _ = capture_client.ReleaseBuffer(num_frames_to_read);
                                }
                                Err(e) => {
                                    // Treat GetBuffer failures as fatal for this
                                    // endpoint (usually AUDCLNT_E_DEVICE_INVALIDATED);
                                    // continuing spun forever logging/looping.
                                    log::error!("WASAPI: GetBuffer failed: {}", e);
                                    let _ = app_handle.emit(
                                        "audio-error",
                                        format!("system: WASAPI GetBuffer failed: {}", e),
                                    );
                                    break;
                                }
                            }
                        }
                        Err(e) => {
                            // Fatal endpoint errors (device invalidated/unplugged)
                            // used to spin forever logging every 10 ms.
                            log::error!("WASAPI: Failed to get packet size: {}", e);
                            let _ = app_handle
                                .emit("audio-error", format!("system: WASAPI failed: {}", e));
                            break;
                        }
                    }
                }
            }

            if let Some(batch) = batcher.flush() {
                emit_audio_chunk(&app_handle, source, sample_rate, channels, batch);
            }
            unsafe {
                let _ = audio_client.Stop();
                let _ = audio_client.Reset();
                if com_initialized {
                    CoUninitialize();
                }
            }
        });

        match ready_rx.recv() {
            Ok(Ok(())) => Ok(WasiLoopbackHandle {
                thread_handle: Some(handle),
            }),
            Ok(Err(e)) => {
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                let _ = handle.join();
                Err("WASAPI loopback capture thread exited before starting".to_string())
            }
        }
    }
}

pub struct WasiLoopbackHandle {
    thread_handle: Option<std::thread::JoinHandle<()>>,
}

impl WasiLoopbackHandle {
    pub fn stop(&mut self) {
        if let Some(handle) = self.thread_handle.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcm_kind_accepts_common_mix_formats_and_rejects_unknown() {
        assert_eq!(pcm_kind_from_format(3, 32).unwrap(), PcmKind::Float32);
        assert_eq!(pcm_kind_from_format(1, 16).unwrap(), PcmKind::Pcm16);
        assert_eq!(pcm_kind_from_format(1, 32).unwrap(), PcmKind::Pcm32);
        assert_eq!(pcm_kind_from_format(0xFFFE, 32).unwrap(), PcmKind::Float32);
        assert!(pcm_kind_from_format(1, 24).is_err());
    }

    #[test]
    fn pcm16_decodes_without_overreading() {
        // One stereo frame at -1.0 / +0.5 in 16-bit PCM.
        let mut raw = Vec::new();
        raw.extend_from_slice(&i16::MIN.to_le_bytes());
        raw.extend_from_slice(&16384i16.to_le_bytes());

        let bytes = decode_to_f32_bytes(&raw, 1, 2, PcmKind::Pcm16);
        assert_eq!(bytes.len(), 8); // 2 samples * 4 bytes f32
        let first = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let second = f32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        assert!((first + 1.0).abs() < 1e-6);
        assert!((second - 0.5).abs() < 1e-6);
    }

    #[test]
    fn float32_decode_clamps_to_available_bytes() {
        let raw = vec![0u8; 16];
        // 4 mono frames requested but only 2 frames available -> 8 bytes.
        let bytes = decode_to_f32_bytes(&raw, 4, 1, PcmKind::Float32);
        assert_eq!(bytes.len(), 16);
        assert_eq!(decode_to_f32_bytes(&[], 4, 1, PcmKind::Float32).len(), 0);
    }
}
