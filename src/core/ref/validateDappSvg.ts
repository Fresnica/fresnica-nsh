/**
 * Narrow directory-icon format, not a general SVG sanitizer. Only canonical
 * geometry/paint reaches the native renderer. Unsupported input fails closed.
 */
const numeric = '[+-]?(?:\\d{1,5}(?:\\.\\d{1,8})?|\\.\\d{1,8})';
const scalar = new RegExp('^' + numeric + '$');
const numberList = new RegExp('^' + numeric + '(?:[ ,\\t\\r\\n]+' + numeric + ')*$');
const colour = /^(?:none|#[\da-f]{3}|#[\da-f]{6})$/i;
const cssName = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;
const pathToken = new RegExp('[MmLlHhVvCcSsQqTtZz]|' + numeric, 'y');
const arity: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };
export const svgIconPrefix = 'data:image/svg+xml,';

function boundedNumbers(text: string): number[] | undefined {
  if (text.length > 96 || !numberList.test(text)) return;
  const values = text.split(/[ ,\t\r\n]+/).map(Number);
  return values.every(value => Math.abs(value) <= 8192) ? values : undefined;
}

function pathData(text: string, budget: { left: number }): string | undefined {
  if (text.length > 12_288 || !/^[ \t\r\n]*[Mm]/.test(text)) return;
  const parts: string[] = [];
  let pos = 0;
  let count = 0;
  let expected = 0;
  let command = '';
  while (pos < text.length) {
    if (/[ ,\t\r\n]/.test(text[pos])) {
      pos++;
      continue;
    }
    pathToken.lastIndex = pos;
    const token = pathToken.exec(text)?.[0];
    if (!token) return;
    pos = pathToken.lastIndex;
    if (/^[A-Za-z]$/.test(token)) {
      if (expected && (!count || count % expected !== 0)) return;
      command = token;
      expected = arity[token.toUpperCase()];
      count = 0;
      if (--budget.left < 0) return;
      parts.push(token);
    } else {
      if (!command || !expected || Math.abs(Number(token)) > 8192) return;
      if (count >= expected && count % expected === 0 && --budget.left < 0) return;
      count++;
      // Keep decimal form: native parsers need not support JS exponent output.
      parts.push(token.startsWith('+') ? token.slice(1) : token);
      if (/[.\d]/.test(text[pos] ?? '')) return; // no oversized/split numeric tokens
    }
  }
  if (expected && (!count || count % expected !== 0)) return;
  return parts.join(' ');
}

export function validateDappSvg(source: string): string | undefined {
  if (source.length < 1 || source.length > 65_536 || /[^\x09\x0a\x0d\x20-\x7e]|&|<!/.test(source)) return;
  let text = source
    .trim()
    .replace(/^<\?xml version=(?:"1\.0"|'1\.0')(?: encoding=(?:"UTF-8"|'UTF-8'))?\?>[ \t\r\n]*/i, '');
  const palette = new Map<string, string>();
  // Accept only the static class-to-hex-fill palette used by catalog icons.
  // No selectors beyond one class, CSS URLs, inheritance rules, or CSS output.
  const paletteBlock = /<defs>\s*<style>\s*([^<>]{1,1024})<\/style>\s*<\/defs>/g;
  text = text.replace(paletteBlock, (block, rules: string, offset: number) => {
    const prefix = text.slice(0, offset);
    if (palette.size || !/^<svg\b[^<>]*>\s*$/.test(prefix)) return block;
    const colourRule =
      /\s*\.([A-Za-z_][A-Za-z0-9_-]{0,31})\s*\{\s*fill\s*:\s*(#[\da-f]{3}(?:[\da-f]{3})?)\s*;?\s*\}\s*/iy;
    for (let offsetRule = 0; offsetRule < rules.length;) {
      colourRule.lastIndex = offsetRule;
      const match = colourRule.exec(rules);
      if (!match || palette.has(match[1]) || palette.size >= 16) return block;
      palette.set(match[1], match[2]);
      offsetRule = colourRule.lastIndex;
    }
    return '';
  });

  const tags = /<\/?[A-Za-z][A-Za-z0-9]*(?:[^<>]*)>/y;
  const properties = /[ \t\r\n]+([A-Za-z][A-Za-z0-9-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/y;
  const stack: string[] = [];
  const output: string[] = [];
  const budget = { left: 2048 };
  let roots = 0;
  let nodes = 0;
  let shapes = 0;
  for (let pos = 0; pos < text.length;) {
    if (/[ \t\r\n]/.test(text[pos])) {
      pos++;
      continue;
    }
    tags.lastIndex = pos;
    const token = tags.exec(text)?.[0];
    if (!token) return;
    pos = tags.lastIndex;
    if (token.startsWith('</')) {
      if (!stack.length || token !== '</' + stack.pop() + '>') return;
      output.push(token);
      continue;
    }
    const head = /^<([A-Za-z][A-Za-z0-9]*)/.exec(token);
    if (!head || ++nodes > 96 || stack.length >= 8) return;
    const tag = head[1];
    const end = /[ \t\r\n]*(\/?)>$/.exec(token);
    if (!end) return;
    const selfClosing = end[1] === '/';
    if (!stack.length) {
      if (tag !== 'svg' || selfClosing || ++roots !== 1) return;
    } else {
      if (stack[stack.length - 1] !== 'svg' && stack[stack.length - 1] !== 'g') return;
      if (tag !== 'g' && tag !== 'path' && tag !== 'rect') return;
    }
    const attrs = new Map<string, string>();
    for (let at = head[0].length; at < end.index;) {
      properties.lastIndex = at;
      const pair = properties.exec(token);
      if (!pair || properties.lastIndex > end.index || attrs.has(pair[1]) || attrs.size >= 16) return;
      const [, name, quoted, singleQuoted] = pair;
      const value = quoted ?? singleQuoted;
      at = properties.lastIndex;
      if (name === 'xmlns') {
        if (tag !== 'svg' || value !== 'http://www.w3.org/2000/svg') return;
      } else if (name === 'id') {
        if (tag !== 'svg' || !cssName.test(value)) return;
      } else if (name === 'class') {
        if (tag === 'svg' || !palette.has(value)) return;
      } else if (name === 'viewBox' && tag === 'svg') {
        const values = boundedNumbers(value);
        if (!values || values.length !== 4 || values[2] < 1 || values[2] > 4096 || values[3] < 1 || values[3] > 4096)
          return;
      } else if (name === 'fill' || name === 'stroke') {
        if (!colour.test(value)) return;
      } else if (name === 'stroke-linecap') {
        if (!['butt', 'round', 'square'].includes(value)) return;
      } else if (name === 'transform' && tag === 'g') {
        const args = /^translate\(([^()]+)\)$/.exec(value)?.[1];
        const values = args && boundedNumbers(args);
        if (!values || values.length > 2 || values.some(v => Math.abs(v) > 4096)) return;
      } else if (
        name === 'stroke-width' ||
        (tag === 'rect' && ['x', 'y', 'width', 'height', 'rx', 'ry'].includes(name))
      ) {
        if (
          !scalar.test(value) ||
          Math.abs(Number(value)) > 4096 ||
          (name !== 'x' && name !== 'y' && Number(value) < 0)
        )
          return;
      } else if (name === 'd' && tag === 'path') {
        const clean = pathData(value, budget);
        if (!clean) return;
        attrs.set(name, clean);
        continue;
      } else return;
      attrs.set(name, value);
    }
    if (tag === 'svg' && !attrs.has('viewBox')) return;
    if (tag === 'path' && !attrs.has('d')) return;
    if (tag === 'rect' && !(Number(attrs.get('width')) > 0 && Number(attrs.get('height')) > 0)) return;
    if (tag === 'path' || tag === 'rect') shapes++;
    const fill = palette.get(attrs.get('class') ?? '');
    if (fill) attrs.set('fill', fill);
    attrs.delete('class');
    attrs.delete('id');
    attrs.delete('xmlns');
    output.push(
      '<' +
        tag +
        [...attrs].map(([name, value]) => ' ' + name + '="' + value + '"').join('') +
        (selfClosing ? '/>' : '>'),
    );
    if (!selfClosing) stack.push(tag);
  }
  const result = output.join('');
  return !stack.length && roots === 1 && shapes > 0 && result.length <= 65_536 ? result : undefined;
}
