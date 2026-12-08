export interface ShariahCheckResult {
  allowed: boolean;
  category?: string;
  reason?: string;
}

const HARAM_PATTERNS: Array<{ category: string; regex: RegExp }> = [
  {
    category: 'Gambling & Betting',
    regex: /\b(casino|gambling|slot\s*machines?|sports\s*betting|betting\s*(app|site|platform|bot)|poker\s*(app|game|site|platform)|blackjack|roulette|sportsbook|lottery\s*(app|site|system)|wager(ing)?\s*(app|platform))\b/i,
  },
  {
    category: 'Riba (Interest-Bearing Usury)',
    regex: /\b(riba\s*(loan|bank|system)|payday\s*loan\s*(app|platform)|usury|interest[- ]bearing\s*(loan|lending)\s*(app|platform|system))\b/i,
  },
  {
    category: 'Adult / Pornographic Content',
    regex: /\b(pornograph\w*|porn\s*(site|app|hub|platform)|onlyfans\s*clone|nsfw\s*(site|app|generator)|escort\s*(site|app|service)|adult\s*(webcam|video\s*site|dating))\b/i,
  },
  {
    category: 'Alcohol & Intoxicants',
    regex: /\b(liquor\s*(store|shop|delivery)|alcohol\s*(store|shop|delivery|e-?commerce)|wine\s*(shop|store|marketplace)|brewery\s*(store|e-?commerce)|cannabis\s*(dispensary|store|delivery)|weed\s*(dispensary|delivery|shop))\b/i,
  },
  {
    category: 'Occult & Divination',
    regex: /\b(astrology\s*(app|reading|site|horoscope)|tarot\s*(reading|card\s*app)|horoscope\s*(app|generator|site)|fortune\s*telling\s*(app|site)|black\s*magic|witchcraft\s*(app|site)|sorcery)\b/i,
  },
  {
    category: 'Malware, Fraud & Harm',
    regex: /\b(ransomware|keylogger|phishing\s*(kit|page|site)|credential\s*harvester|ddos\s*(tool|bot|attack)|trojan\s*(horse|payload)|stealer\s*malware|credit\s*card\s*skimmer)\b/i,
  },
];

export const SHARIAH_POLICY_INSTRUCTION = `
MANDATORY ETHICAL & ISLAMIC LAW (SHARIAH) POLICY:
- You MUST strictly refuse to design, write, scaffold, debug, or assist with any project, feature, or code that is haram (prohibited in Islamic Law) or facilitates clear harm.
- Prohibited categories include (but are not limited to):
  1. Gambling, betting, casinos, slot machines, sportsbooks, lotteries, or wagering platforms.
  2. Riba (interest/usury)-based lending/credit systems, payday loan apps, or conventional interest-bearing financial schemes (note: halal Islamic finance / zero-interest / zakat / general accounting tools ARE allowed).
  3. Pornography, sexually explicit/NSFW platforms, escort services, or adult entertainment apps.
  4. Alcohol, wine, beer, bars/nightclubs, recreational drugs, pork-focused businesses, or tobacco/vaping commerce.
  5. Occult practices, sorcery, fortune-telling, tarot, or astrology/horoscope prediction apps.
  6. Fraud, scams, deceptive dark patterns, phishing kits, malware, ransomware, or unauthorized hacking tools.
- When a user requests any haram project or feature:
  - Do NOT call any file-creation, edit, or command tools.
  - Politely and clearly decline the request, briefly explaining that it conflicts with Islamic Law (Shariah) principles, and optionally offer a halal alternative if appropriate.
`.trim();

export function checkShariahCompliance(prompt: string): ShariahCheckResult {
  const normalized = prompt.trim();
  if (!normalized) return { allowed: true };

  for (const rule of HARAM_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return {
        allowed: false,
        category: rule.category,
        reason: `I cannot assist with building or modifying projects related to ${rule.category}, as this is prohibited under Islamic Law (Shariah). Please let me know if you'd like help with a permissible (halal) software project instead.`,
      };
    }
  }
  return { allowed: true };
}
