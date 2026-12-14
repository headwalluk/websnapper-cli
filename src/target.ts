const TARGET_PROTOCOLS = ['http:', 'https:'];

/** The target URL a command was given as its one operand, or the problem with it. */
export function parseTarget(operands: readonly string[], usage: string): { target: URL } | { problem: string } {
  const [operand] = operands;
  let result: { target: URL } | { problem: string };
  if (operand === undefined || operands.length > 1) {
    result = { problem: operand === undefined ? `Give a URL: ${usage}` : `Give one URL; got ${operands.length}: ${operands.join(' ')}.` };
  } else if (!URL.canParse(operand) || !TARGET_PROTOCOLS.includes(new URL(operand).protocol)) {
    const hint = URL.canParse(`https://${operand}`) && !operand.includes('://') ? ` Did you mean https://${operand}?` : '';
    result = { problem: `"${operand}" is not an http:// or https:// URL.${hint}` };
  } else {
    result = { target: new URL(operand) };
  }
  return result;
}
