// Vitest globals are available (configured in vitest.config.ts with globals: true)

// Mock Tauri APIs
const mockInvoke = vi.fn()
const mockSave = vi.fn()
const mockWriteTextFile = vi.fn()
const mockWriteFile = vi.fn()
const mockChannels: Array<{ onmessage: ((message: string) => void) | null }> = []

class MockChannel {
  onmessage: ((message: string) => void) | null = null
  constructor() {
    mockChannels.push(this)
  }
}

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
  Channel: MockChannel,
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: mockSave,
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeTextFile: mockWriteTextFile,
  writeFile: mockWriteFile,
}))

describe('Tauri Services', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockChannels.length = 0
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('saveFile', () => {
    it('should save file when user selects a path', async () => {
      const { saveFile } = await import('../tauri')
      
      mockSave.mockResolvedValue('/path/to/file.md')
      mockWriteTextFile.mockResolvedValue(undefined)

      const result = await saveFile('test content', 'test.md')

      expect(result).toBe(true)
      expect(mockSave).toHaveBeenCalledWith({
        defaultPath: 'test.md',
        filters: [
          { name: 'Markdown', extensions: ['md'] },
          { name: 'Text', extensions: ['txt'] },
        ],
      })
      expect(mockWriteTextFile).toHaveBeenCalledWith('/path/to/file.md', 'test content')
    })

    it('should return false when user cancels the dialog', async () => {
      const { saveFile } = await import('../tauri')
      
      mockSave.mockResolvedValue(null)

      const result = await saveFile('test content', 'test.md')

      expect(result).toBe(false)
      expect(mockWriteTextFile).not.toHaveBeenCalled()
    })
  })

  describe('saveBinaryFile', () => {
    it('writes binary data to the chosen path with an extension filter', async () => {
      const { saveBinaryFile } = await import('../tauri')
      mockSave.mockResolvedValue('C:/exports/backup.zip')
      mockWriteFile.mockResolvedValue(undefined)

      const data = new Uint8Array([1, 2, 3])
      const saved = await saveBinaryFile(data, 'backup.zip')

      expect(saved).toBe(true)
      expect(mockSave).toHaveBeenCalledWith({
        defaultPath: 'backup.zip',
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      })
      expect(mockWriteFile).toHaveBeenCalledWith('C:/exports/backup.zip', data)
    })

    it('returns false and skips writing when the dialog is cancelled', async () => {
      const { saveBinaryFile } = await import('../tauri')
      mockSave.mockResolvedValue(null)

      const saved = await saveBinaryFile(new Uint8Array([1]), 'backup.zip')

      expect(saved).toBe(false)
      expect(mockWriteFile).not.toHaveBeenCalled()
    })
  })

  describe('tauriTranslationService', () => {
    it('should call translate_text command with a per-request channel', async () => {
      const { tauriTranslationService } = await import('../tauri')

      mockInvoke.mockResolvedValue('Translated text')

      const result = await tauriTranslationService.translate(
        'Hello',
        { sourceLanguage: 'en', targetLanguage: 'es' }
      )

      expect(mockInvoke).toHaveBeenCalledWith('translate_text', {
        text: 'Hello',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        onEvent: expect.anything(),
      })
      expect(mockChannels).toHaveLength(1)
      expect(result).toBe('Translated text')
    })

    it('should call onChunk callback for deltas delivered on the channel', async () => {
      const { tauriTranslationService } = await import('../tauri')
      const onChunk = vi.fn(async () => {})

      mockInvoke.mockImplementation(async (_cmd: string, args: { onEvent: MockChannel }) => {
        args.onEvent.onmessage?.('Hello ')
        args.onEvent.onmessage?.('world')
        return ''
      })

      const result = await tauriTranslationService.translate(
        'Hello',
        { sourceLanguage: 'en', targetLanguage: 'es' },
        onChunk
      )

      expect(onChunk).toHaveBeenCalledWith('Hello ')
      expect(onChunk).toHaveBeenCalledWith('world')
      expect(result).toBe('Hello world')
    })
  })

  describe('tauriSummarizationService', () => {
    it('should call summarize_text command with correct parameters', async () => {
      const { tauriSummarizationService } = await import('../tauri')
      
      mockInvoke.mockResolvedValue('Summary text')

      const result = await tauriSummarizationService.summarize('Long text to summarize')

      expect(mockInvoke).toHaveBeenCalledWith('summarize_text', { text: 'Long text to summarize' })
      expect(result).toBe('Summary text')
    })

    it('should propagate errors from the command', async () => {
      const { tauriSummarizationService } = await import('../tauri')
      
      mockInvoke.mockRejectedValue(new Error('Summarization failed'))

      await expect(
        tauriSummarizationService.summarize('Test')
      ).rejects.toThrow('Summarization failed')
    })
  })

  describe('tauriAudioDeviceService', () => {
    describe('getAudioDevices', () => {
      it('should return audio devices from the command', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockResolvedValue([
          ['device1', 'Microphone 1'],
          ['device2', 'Microphone 2'],
        ])

        const result = await tauriAudioDeviceService.getAudioDevices()

        expect(result).toEqual([
          { id: 'device1', name: 'Microphone 1' },
          { id: 'device2', name: 'Microphone 2' },
        ])
      })

      it('should return empty array on error', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockRejectedValue(new Error('Failed to get devices'))

        const result = await tauriAudioDeviceService.getAudioDevices()

        expect(result).toEqual([])
      })
    })

    describe('getSystemAudioDevices', () => {
      it('should return system audio devices from the command', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockResolvedValue([
          ['sys1', 'System Audio 1'],
        ])

        const result = await tauriAudioDeviceService.getSystemAudioDevices()

        expect(result).toEqual([
          { id: 'sys1', name: 'System Audio 1' },
        ])
      })

      it('should return empty array on error', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockRejectedValue(new Error('Failed to get system devices'))

        const result = await tauriAudioDeviceService.getSystemAudioDevices()

        expect(result).toEqual([])
      })
    })

    describe('saveDeviceSettings', () => {
      it('should call save_device_settings command with correct parameters', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockResolvedValue(undefined)

        await tauriAudioDeviceService.saveDeviceSettings('mic1', 'sys1', 'dual')

        expect(mockInvoke).toHaveBeenCalledWith('save_device_settings', {
          micDevice: 'mic1',
          systemAudioDevice: 'sys1',
          captureMode: 'dual',
        })
      })

      it('should handle null device values', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockResolvedValue(undefined)

        await tauriAudioDeviceService.saveDeviceSettings(null, null, 'mic')

        expect(mockInvoke).toHaveBeenCalledWith('save_device_settings', {
          micDevice: null,
          systemAudioDevice: null,
          captureMode: 'mic',
        })
      })
    })

    describe('getConfig', () => {
      it('should return config from the command', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockResolvedValue({
          mic_device: 'mic1',
          system_audio_device: 'sys1',
          capture_mode: 'dual',
        })

        const result = await tauriAudioDeviceService.getConfig()

        expect(result).toEqual({
          mic_device: 'mic1',
          system_audio_device: 'sys1',
          capture_mode: 'dual',
        })
      })

      it('should return empty object on error', async () => {
        const { tauriAudioDeviceService } = await import('../tauri')
        
        mockInvoke.mockRejectedValue(new Error('Failed to get config'))

        const result = await tauriAudioDeviceService.getConfig()

        expect(result).toEqual({})
      })
    })
  })
})