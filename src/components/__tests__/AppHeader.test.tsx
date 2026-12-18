// Vitest globals are available - no explicit imports needed
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AppHeader } from '../AppHeader';

// Mock next/navigation
const mockPush = vi.fn();
const mockPathname = vi.fn(() => '/');
const mockToggleDarkMode = vi.fn();
let mockIsDarkMode = true;

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
  usePathname: () => mockPathname(),
}));

vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    isDarkMode: mockIsDarkMode,
    toggleDarkMode: mockToggleDarkMode,
  }),
}));

describe('AppHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname.mockReturnValue('/');
    mockIsDarkMode = true;
  });

  it('should render the logo', () => {
    render(<AppHeader />);
    expect(screen.getByText('SoulNotes')).toBeDefined();
  });

  it('should render all mode tabs with themed icons', () => {
    render(<AppHeader />);

    for (const label of ['Transcribe', 'Conversation', 'Flashcards', 'Dashboard']) {
      expect(screen.getByTitle(label)).toBeDefined();
    }
    expect(document.querySelectorAll('nav button svg')).toHaveLength(4);
  });

  it('should show Transcribe tab as active on home page', () => {
    mockPathname.mockReturnValue('/');
    render(<AppHeader />);
    
    const transcribeTab = screen.getByText('Transcribe').closest('button');
    expect(transcribeTab?.className).toContain('sn-tab-active');
  });

  it('should show Flashcards tab as active on flashcards page', () => {
    mockPathname.mockReturnValue('/flashcards');
    render(<AppHeader />);
    
    const flashcardsTab = screen.getByText('Flashcards').closest('button');
    expect(flashcardsTab?.className).toContain('sn-tab-active');
  });

  it('should navigate to conversation page when clicking Conversation tab', () => {
    render(<AppHeader />);
    
    fireEvent.click(screen.getByText('Conversation'));
    
    expect(mockPush).toHaveBeenCalledWith('/conversation');
  });

  it('should navigate to flashcards page when clicking Flashcards tab', () => {
    render(<AppHeader />);
    
    fireEvent.click(screen.getByText('Flashcards'));
    
    expect(mockPush).toHaveBeenCalledWith('/flashcards');
  });

  it('should navigate to dashboard page when clicking Dashboard tab', () => {
    render(<AppHeader />);
    
    fireEvent.click(screen.getByText('Dashboard'));
    
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });

  it('should navigate to home page when clicking Transcribe tab', () => {
    render(<AppHeader />);
    
    fireEvent.click(screen.getByText('Transcribe'));
    
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('offers a theme toggle from every mode (dark -> light)', () => {
    render(<AppHeader />);

    fireEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }));

    expect(mockToggleDarkMode).toHaveBeenCalledTimes(1);
  });

  it('offers a theme toggle from every mode (light -> dark)', () => {
    mockIsDarkMode = false;
    render(<AppHeader />);

    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }));

    expect(mockToggleDarkMode).toHaveBeenCalledTimes(1);
  });
});