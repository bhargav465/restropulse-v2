/**
 * Display-only formatting for a restaurant name: capitalize the first letter of
 * each word and leave the rest as the owner typed it, so "bawarchi" shows as
 * "Bawarchi" while "McDonald's" or "KFC" stay intact. The stored name is never
 * changed.
 */
export function formatRestaurantName(name: string): string {
    return name.replace(/(^|[\s\-/(&])(\p{Ll})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}
