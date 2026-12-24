const tokenPattern = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|@import\b|[\w-]+\(|[(),;{}]/gi;
const urlValue = /\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|((?:\\[\s\S]|[^\s"'()\\])*))\s*\)/y;

function unescapeCss(value) {
  return value.replace(/\\(?:([a-f\d]{1,6})(?:\r\n|[\t\n\r\f ])?|(\r\n|[\n\r\f])|([\s\S]))/gi, (_, hex, newline, char) => {
    if (!hex) return newline ? '' : char;
    const point = parseInt(hex, 16);
    return !point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? '\ufffd' : String.fromCodePoint(point);
  });
}

export function cssReferences(css) {
  const tokens = new RegExp(tokenPattern), references = [], functions = [];
  let position = 0, expectImport = false;
  for (let match; (match = tokens.exec(css)); ) {
    const [token] = match, lower = token.toLowerCase(), current = functions.at(-1);
    if (css.slice(position, match.index).trim()) {
      expectImport = false;
      if (current) current.expectImage = false;
    }
    position = tokens.lastIndex;
    if (token.startsWith('/*')) continue;
    const imported = expectImport, image = current?.expectImage;
    expectImport = lower === '@import';
    if (current) current.expectImage = token === ',' && current.imageSet;
    if (lower === 'url(') {
      urlValue.lastIndex = position;
      const value = urlValue.exec(css);
      if (value) {
        position = tokens.lastIndex = urlValue.lastIndex;
        references.push({ raw: unescapeCss(value[1] ?? value[2] ?? value[3]), start: match.index, end: position, imported, image: Boolean(image), string: false });
      }
    } else if ((token[0] === '"' || token[0] === "'") && (imported || image)) {
      references.push({ raw: unescapeCss(token.slice(1, -1)), start: match.index, end: position, imported, image: Boolean(image), string: true });
    } else if (token.endsWith('(')) {
      const imageSet = lower === 'image-set(' || lower === '-webkit-image-set(';
      functions.push({ imageSet, expectImage: imageSet });
    } else if (token === ')') functions.pop();
  }
  return references;
}

function cssReplacement(reference, value) {
  const quoted = '"' + value.replace(/["\\\n\r\f]/g, char => '\\' + char.codePointAt(0).toString(16) + ' ') + '"';
  return reference.string ? quoted : 'url(' + quoted + ')';
}

export function rewriteCss(css, resolve) {
  let result = '', position = 0;
  for (const reference of cssReferences(css)) {
    result += css.slice(position, reference.start) + cssReplacement(reference, resolve(reference.raw));
    position = reference.end;
  }
  return result + css.slice(position);
}

export async function rewriteCssAsync(css, resolve) {
  let result = '', position = 0;
  for (const reference of cssReferences(css)) {
    result += css.slice(position, reference.start) + cssReplacement(reference, await resolve(reference.raw));
    position = reference.end;
  }
  return result + css.slice(position);
}
