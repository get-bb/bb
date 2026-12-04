/**
 * A pairing code as Machines keeps it (`K7QM-2XRA`, made in links.ts), from however a person
 * typed it: in any case, with or without its dash, with spaces. For the server, which compares,
 * and for the page, which shows it. What is not eight letters and digits is left as typed (in
 * capitals), and is simply not a code.
 */
export function pairingCode(typed: string): string {
  const letters = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return letters.length === 8
    ? `${letters.slice(0, 4)}-${letters.slice(4)}`
    : typed.trim().toUpperCase();
}
