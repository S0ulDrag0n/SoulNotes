'use client';

import { useEffect, useState } from 'react';
import { SparklesIcon, StarIcon, TrophyIcon } from './icons';

interface LevelUpModalProps {
  isOpen: boolean;
  onClose: () => void;
  level: number;
  levelName: string;
}

function Confetti() {
  const colors = ['#8b7bff', '#22d3ee', '#f472b6', '#fbbf24', '#34d399', '#fb7185', '#60a5fa', '#c084fc'];
  const confettiPieces = Array.from({ length: 50 }, (_, i) => ({
    id: i,
    left: Math.random() * 100,
    delay: Math.random() * 2,
    duration: 2 + Math.random() * 2,
    color: colors[Math.floor(Math.random() * colors.length)],
    size: 5 + Math.random() * 10,
  }));

  return (
    <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {confettiPieces.map((piece) => (
        <div
          key={piece.id}
          className="confetti"
          style={{
            left: `${piece.left}%`,
            animationDelay: `${piece.delay}s`,
            animationDuration: `${piece.duration}s`,
            backgroundColor: piece.color,
            width: piece.size,
            height: piece.size,
            borderRadius: Math.random() > 0.5 ? '50%' : '0',
          }}
        />
      ))}
    </div>
  );
}

export function LevelUpModal({ isOpen, onClose, level, levelName }: LevelUpModalProps) {
  const [showConfetti, setShowConfetti] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setShowConfetti(true);
      const timer = setTimeout(() => setShowConfetti(false), 4000);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <>
      {showConfetti && <Confetti />}
      <div className="sn-backdrop">
        <div className="sn-modal animate-celebrate mx-4 max-w-md p-8 text-center">
          <div className="sn-float mx-auto mb-4 flex w-fit text-[var(--sn-warn)]" aria-hidden="true">
            <TrophyIcon size={56} />
          </div>
          <h2 className="sn-gradient-text mb-2 text-3xl font-bold tracking-tight">
            Level Up!
          </h2>
          <div className="mb-4 text-5xl font-bold text-[var(--sn-warn)]">
            {level}
          </div>
          <p className="mb-6 text-lg sn-muted">
            You are now a <span className="font-semibold text-[var(--sn-accent)]">{levelName}</span>!
          </p>
          <div className="mb-6 flex justify-center gap-2 text-[var(--sn-accent)]" aria-hidden="true">
            <StarIcon size={20} />
            <SparklesIcon size={20} />
            <StarIcon size={20} />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="sn-btn sn-btn-primary px-6"
          >
            Continue
          </button>
        </div>
      </div>
    </>
  );
}
