/** Numbers of the god's power and rank (M5-39), for tuning. See docs/systems/god-powers.md, "Power and rank". */

export const RANK = {
  /** So much devotion, of all adults together, is one power: about what a devout one gives. */
  devotionPerPower: 100,
  /**
   * Power from which on a rank is reached. A founding group brings 14 to 21; a village that does not
   * believe has 1 to 2, and is won at about 15 (24 adults at 60). One good deed alone gives it 4 to 5.
   */
  from: { whisper: 0, village: 6 },
  /** How often the god may rise (ticks). */
  stepTicks: 50,
  /** Worship is over when nobody has prayed for so long (ticks): each who prays does it every 50. */
  quietTicks: 100,
} as const;
