export const WEEKLY_LEADERBOARD_SEASON_START = "2026-11-16";

export const WEEKLY_COIN_TIERS = [
  { from: 1, to: 1, coins: 5000 },
  { from: 2, to: 2, coins: 3000 },
  { from: 3, to: 3, coins: 2000 },
  { from: 4, to: 10, coins: 1000 },
  { from: 11, to: 50, coins: 500 },
  { from: 51, to: 100, coins: 200 },
] as const;

export const WEEKLY_PRIZE_SLOTS = [
  { championSkin: "champion", championName: "بطل الحروف", silverName: "إطار الوصيف · الأسبوع 1", bronzeName: "إطار المركز الثالث · الأسبوع 1", silverColors: ["#33C5A1", "#B6F3E2", "#12634F"], bronzeColors: ["#E88D5B", "#FFD2A8", "#8B3E26"] },
  { championSkin: "kaftan", championName: "أمير الأطلس", silverName: "إطار الوصيف · الأسبوع 2", bronzeName: "إطار المركز الثالث · الأسبوع 2", silverColors: ["#427AA8", "#A9D9F0", "#1D3858"], bronzeColors: ["#8B6BEE", "#D7C9FF", "#4C32A0"] },
  { championSkin: "fassi", championName: "حكيم فاس", silverName: "إطار الوصيف · الأسبوع 3", bronzeName: "إطار المركز الثالث · الأسبوع 3", silverColors: ["#D8A332", "#FFE6A5", "#805B14"], bronzeColors: ["#33A9A0", "#B3EEE4", "#1D5A54"] },
  { championSkin: "sahrawi", championName: "فارس الصحراء", silverName: "إطار الوصيف · الأسبوع 4", bronzeName: "إطار المركز الثالث · الأسبوع 4", silverColors: ["#8B6BEE", "#D7C9FF", "#4C32A0"], bronzeColors: ["#D8A332", "#FFE6A5", "#805B14"] },
  { championSkin: "hacker", championName: "ساحر الكلمات", silverName: "إطار الوصيف · الأسبوع 5", bronzeName: "إطار المركز الثالث · الأسبوع 5", silverColors: ["#33A9A0", "#B3EEE4", "#1D5A54"], bronzeColors: ["#427AA8", "#A9D9F0", "#1D3858"] },
  { championSkin: "superhero", championName: "حامي اللغة", silverName: "إطار الوصيف · الأسبوع 6", bronzeName: "إطار المركز الثالث · الأسبوع 6", silverColors: ["#E88D5B", "#FFD2A8", "#8B3E26"], bronzeColors: ["#33C5A1", "#B6F3E2", "#12634F"] },
  { championSkin: "legend", championName: "أسطورة المغرب", silverName: "إطار الوصيف · الأسبوع 7", bronzeName: "إطار المركز الثالث · الأسبوع 7", silverColors: ["#D8A332", "#FFE6A5", "#805B14"], bronzeColors: ["#8B6BEE", "#D7C9FF", "#4C32A0"] },
  { championSkin: "elite", championName: "نخبة الحروف", silverName: "إطار الوصيف · الأسبوع 8", bronzeName: "إطار المركز الثالث · الأسبوع 8", silverColors: ["#427AA8", "#A9D9F0", "#1D3858"], bronzeColors: ["#E88D5B", "#FFD2A8", "#8B3E26"] },
] as const;

export function weeklyPrizeSlot(weekStart: string): number {
  const start = Date.parse(`${WEEKLY_LEADERBOARD_SEASON_START}T00:00:00Z`);
  const week = Date.parse(`${weekStart}T00:00:00Z`);
  const index = Math.floor((week - start) / (7 * 24 * 60 * 60 * 1000));
  return ((index % WEEKLY_PRIZE_SLOTS.length) + WEEKLY_PRIZE_SLOTS.length) % WEEKLY_PRIZE_SLOTS.length;
}

export function weeklyCoinPrize(rank: number): number {
  return WEEKLY_COIN_TIERS.find((tier) => rank >= tier.from && rank <= tier.to)?.coins ?? 0;
}

export function weeklyCosmeticPrize(rank: number, slot: number): { kind: "skin" | "frame"; id: string; name: string } | null {
  const prize = WEEKLY_PRIZE_SLOTS[slot];
  if (rank === 1) return { kind: "skin", id: prize.championSkin, name: prize.championName };
  if (rank === 2) return { kind: "frame", id: `weekly_silver_${slot + 1}`, name: prize.silverName };
  if (rank === 3) return { kind: "frame", id: `weekly_bronze_${slot + 1}`, name: prize.bronzeName };
  return null;
}
