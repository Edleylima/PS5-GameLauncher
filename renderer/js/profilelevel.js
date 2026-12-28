// Profile level (V61): one number from hours played plus achievements
// unlocked, calculated when the profile is shown — nothing runs while a
// game is open. 10 XP per hour, 25 XP per achievement; each level needs
// more than the last (level n starts at 100*(n-1)^2 XP).

export function profileLevel(totalMinutes = 0, achievementsUnlocked = 0) {
  const hours = Math.max(0, Math.floor((Number(totalMinutes) || 0) / 60));
  const unlocked = Math.max(0, Math.floor(Number(achievementsUnlocked) || 0));
  const xp = hours * 10 + unlocked * 25;
  const level = Math.floor(Math.sqrt(xp / 100)) + 1;
  const floorXp = 100 * (level - 1) * (level - 1);
  const nextXp = 100 * level * level;
  return {
    level,
    xp,
    hours,
    unlocked,
    progress: nextXp > floorXp ? Math.min(1, (xp - floorXp) / (nextXp - floorXp)) : 0,
    toNext: Math.max(0, nextXp - xp),
  };
}
