// Matches Arabic, Arabic Supplement, Extended-A, and Presentation Forms blocks.
const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_CHAR_REGEX = /[A-Za-z]/g;

/**
 * Returns true if the string contains any Arabic script characters.
 */
export function containsArabic(text: string): boolean {
  ARABIC_CHAR_REGEX.lastIndex = 0;
  return ARABIC_CHAR_REGEX.test(text);
}

/**
 * Determines base reading direction for a single transcript segment so Arabic
 * renders RTL while Indonesian/English stays LTR inside the same container.
 */
export function getSegmentDirection(
  text: string,
  segmentLanguage?: string,
): 'rtl' | 'ltr' {
  if (segmentLanguage === 'ar') return 'rtl';
  if (segmentLanguage === 'id' || segmentLanguage === 'en') return 'ltr';

  const arabicCount = (text.match(ARABIC_CHAR_REGEX) ?? []).length;
  if (arabicCount === 0) return 'ltr';

  const latinCount = (text.match(LATIN_CHAR_REGEX) ?? []).length;
  // Use RTL when Arabic script accounts for at least half the alphabetic characters.
  return arabicCount >= latinCount ? 'rtl' : 'ltr';
}
