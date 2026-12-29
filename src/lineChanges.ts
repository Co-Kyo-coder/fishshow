type Mark = "+" | "−" | " ";
type Block = { mark: Mark; lines: string[] };

/** Unified diff from the current file to the selected version. */
export function lineChanges(current: string, selected: string) {
  const lines = (text: string) => (text ? text.split(/\r?\n/) : []);
  const a = lines(current);
  const b = lines(selected);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const blocks: Block[] = [];
  let added = 0;
  let removed = 0;
  function append(mark: Mark, row: string) {
    if (mark === "+") added++;
    if (mark === "−") removed++;
    if (blocks.at(-1)?.mark !== mark) blocks.push({ mark, lines: [] });
    blocks.at(-1)!.lines.push(row);
  }
  if (endA === start && endB === start) return { blocks, added, removed };
  a.slice(Math.max(0, start - 2), start).forEach((s) => append(" ", s));
  const height = endA - start;
  const width = endB - start;
  // Bound memory and CPU. For large replacements display the two whole
  // changed sections instead of constructing a quadratic LCS table.
  if (height * width > 300_000 || !height || !width) {
    a.slice(start, endA).forEach((s) => append("−", s));
    b.slice(start, endB).forEach((s) => append("+", s));
  } else {
    const stride = width + 1;
    const lengths = new Uint32Array((height + 1) * stride);
    for (let i = height - 1; i >= 0; i--) {
      for (let j = width - 1; j >= 0; j--) {
        const at = i * stride + j;
        lengths[at] =
          a[start + i] === b[start + j]
            ? 1 + lengths[at + stride + 1]
            : Math.max(lengths[at + 1], lengths[at + stride]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < height || j < width) {
      const at = i * stride + j;
      if (i < height && j < width && a[start + i] === b[start + j]) {
        append(" ", a[start + i++]);
        j++;
      } else if (
        i < height &&
        (j === width || lengths[at + stride] >= lengths[at + 1])
      ) {
        append("−", a[start + i++]);
      } else {
        append("+", b[start + j++]);
      }
    }
  }
  a.slice(endA, endA + 2).forEach((s) => append(" ", s));
  return { blocks, added, removed };
}
