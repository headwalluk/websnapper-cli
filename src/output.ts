const BYTES_PER_UNIT = 1000;
const UNITS = ['B', 'KB', 'MB', 'GB'] as const;
/** Below this, sizes in KB and up keep one decimal. */
const WHOLE_NUMBER_FROM = 10;
const COLUMN_GAP = '   ';
/** The widest a column is padded to; without a limit, one huge cell would be repeated as padding on every row. */
const MAX_COLUMN_WIDTH = 60;

/** A size in decimal units: "999 B", "1.4 KB", "123 KB". */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unitIndex = 0;
  while (value >= BYTES_PER_UNIT && unitIndex < UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unitIndex += 1;
  }
  // Rounding 9.96 to one decimal gives "10.0"; show it as a whole number instead.
  const oneDecimal = Math.round(value * 10) / 10;
  const text = unitIndex === 0 || oneDecimal >= WHOLE_NUMBER_FROM ? String(Math.round(value)) : oneDecimal.toFixed(1);
  return `${text} ${UNITS[unitIndex]}`;
}

/** Lays rows out in columns, every column but the last padded to its widest cell, up to MAX_COLUMN_WIDTH. */
export function columns(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.min(MAX_COLUMN_WIDTH, Math.max(widths[index] ?? 0, cell.length));
    });
  }
  return rows.map((row) => row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0))).join(COLUMN_GAP));
}

/** "No hosts configured", "One host configured:", "3 hosts configured:". */
export function hostCountHeading(count: number): string {
  return count === 0 ? 'No hosts configured' : `${count === 1 ? 'One host' : `${count} hosts`} configured:`;
}

/** Text on one line: each run of whitespace, line breaks included, becomes a space. */
export function flattenWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const CONTROL_CHARACTERS_EXCEPT_NEWLINE = /(?!\n)\p{Cc}/gu;

/** Shows control characters as \xNN, so text from a server can't drive the terminal. Line breaks are kept. */
export function escapeControlCharacters(text: string): string {
  return text.replace(CONTROL_CHARACTERS_EXCEPT_NEWLINE, (character) => `\\x${character.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
