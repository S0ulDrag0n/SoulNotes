// Vitest globals are available - no explicit imports needed
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import DashboardPage from '../page';

// ---------------------------------------------------------------------------
// The dashboard language switch used to let an in-flight request for the
// PREVIOUS language resolve last and overwrite the new selection's profile
// and weekly chart (2026-12-14 audit). These tests keep the cancellation
// guard honest with deliberately out-of-order responses.
// ---------------------------------------------------------------------------

const mockGetAllProfiles = vi.fn();
const mockGetProfile = vi.fn();
const mockGetWeeklyProgress = vi.fn();

vi.mock('@/lib/learning-profile-service', () => ({
  getLearningProfileService: () =>
    Promise.resolve({
      getAllProfiles: (...args: unknown[]) => mockGetAllProfiles(...args),
      getProfile: (...args: unknown[]) => mockGetProfile(...args),
      getWeeklyProgress: (...args: unknown[]) => mockGetWeeklyProgress(...args),
    }),
}));

vi.mock('@/components/StreakDisplay', () => ({ StreakDisplay: () => <div data-testid="streak" /> }));
vi.mock('@/components/XPDisplay', () => ({ XPDisplay: () => <div data-testid="xp" /> }));
vi.mock('@/components/AchievementsDisplay', () => ({
  AchievementsDisplay: () => <div data-testid="achievements" />,
}));
vi.mock('@/components/LearningProfileCard', () => ({
  LearningProfileCard: ({ profile }: { profile: { id: string } }) => (
    <div data-testid="profile">{profile.id}</div>
  ),
}));
vi.mock('@/components/PracticeRecommendations', () => ({
  PracticeRecommendations: () => <div data-testid="recommendations" />,
}));
vi.mock('@/components/PronunciationCard', () => ({
  PronunciationCard: () => <div data-testid="pronunciation" />,
}));
vi.mock('@/components/WeeklyProgressChart', () => ({
  WeeklyProgressChart: ({ data }: { data: unknown[] }) => (
    <div data-testid="chart">{data.length}</div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function profileStub(id: string, language: string) {
  return { id, language } as never;
}

describe('Dashboard language switch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAllProfiles.mockReset();
    mockGetProfile.mockReset();
    mockGetWeeklyProgress.mockReset();
  });

  it('discards a stale profile/weekly response for a previously selected language', async () => {
    const staleEnProfile = deferred<unknown>();
    const staleEnWeekly = deferred<unknown[]>();

    mockGetAllProfiles.mockResolvedValue([
      profileStub('p-en', 'en'),
      profileStub('p-es', 'es'),
    ]);
    mockGetProfile.mockImplementation((language: string) =>
      language === 'en' ? staleEnProfile.promise : Promise.resolve(profileStub('p-es', 'es'))
    );
    mockGetWeeklyProgress.mockImplementation((language: string) =>
      language === 'en' ? staleEnWeekly.promise : Promise.resolve([{ week: 1 }, { week: 2 }])
    );

    render(<DashboardPage />);

    // The language selector appears once the profile list is known, even
    // while the initial 'en' load is still in flight.
    const select = await screen.findByRole('combobox');

    fireEvent.change(select, { target: { value: 'es' } });

    // 'es' (fully resolved) wins the render...
    await waitFor(() => {
      expect(screen.getByTestId('chart')).toHaveTextContent('2');
    });
    expect(screen.getByTestId('profile')).toHaveTextContent('p-es');

    // ...then the abandoned 'en' requests resolve late. They must NOT
    // overwrite the 'es' view.
    staleEnProfile.resolve(profileStub('p-en', 'en'));
    staleEnWeekly.resolve([{ week: 9 }]);

    await new Promise((r) => setTimeout(r, 20));

    expect(screen.getByTestId('chart')).toHaveTextContent('2');
    expect(screen.getByTestId('profile')).toHaveTextContent('p-es');
  });

  it('dedupes and sorts the language selector options', async () => {
    mockGetAllProfiles.mockResolvedValue([
      profileStub('p2', 'es'),
      profileStub('p1', 'es'), // duplicate language row
      profileStub('p0', 'en'),
    ]);
    mockGetProfile.mockImplementation((language: string) =>
      Promise.resolve(profileStub(`p-${language}`, language))
    );
    mockGetWeeklyProgress.mockResolvedValue([]);

    render(<DashboardPage />);

    const select = await screen.findByRole('combobox');
    const options = Array.from(select.querySelectorAll('option')).map((o) => o.value);
    expect(options).toEqual(['en', 'es']);
  });
});

describe('Dashboard page states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAllProfiles.mockReset();
    mockGetProfile.mockReset();
    mockGetWeeklyProgress.mockReset();
  });

  it('shows an accessible loading status while the first profile load is in flight', async () => {
    const pending = deferred<unknown[]>();
    mockGetAllProfiles.mockReturnValue(pending.promise);
    mockGetProfile.mockResolvedValue(profileStub('p-en', 'en'));
    mockGetWeeklyProgress.mockResolvedValue([]);

    render(<DashboardPage />);
    expect(screen.getByRole('status', { name: 'Loading dashboard' })).toBeInTheDocument();

    pending.resolve([profileStub('p-en', 'en')]);
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading dashboard' })).not.toBeInTheDocument();
    });
  });

  it('error state: explains the failure and offers Refresh Page', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGetAllProfiles.mockRejectedValue(new Error('db down'));
    mockGetProfile.mockResolvedValue(null);
    mockGetWeeklyProgress.mockResolvedValue([]);

    render(<DashboardPage />);

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(
      screen.getByText('Failed to load your learning profile. Please try refreshing the page.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh Page' })).toBeInTheDocument();
    errorSpy.mockRestore();
  });

  it('no profiles yet: shows the start-practicing call-to-action and an empty chart', async () => {
    mockGetAllProfiles.mockResolvedValue([]);
    mockGetProfile.mockResolvedValue(null);
    mockGetWeeklyProgress.mockResolvedValue([]);

    render(<DashboardPage />);

    expect(await screen.findByText(/Start practicing to build your learning profile/)).toBeInTheDocument();
    expect(screen.getByTestId('chart')).toHaveTextContent('0');
    expect(screen.queryByTestId('profile')).not.toBeInTheDocument();
  });

  it('the language selector has an accessible name', async () => {
    mockGetAllProfiles.mockResolvedValue([profileStub('p-en', 'en'), profileStub('p-es', 'es')]);
    mockGetProfile.mockResolvedValue(profileStub('p-en', 'en'));
    mockGetWeeklyProgress.mockResolvedValue([]);

    render(<DashboardPage />);

    expect(await screen.findByRole('combobox', { name: 'Select language' })).toBeInTheDocument();
  });
});
