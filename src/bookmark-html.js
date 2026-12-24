const SPACE = /[\t\n\f\r ]/;
const ATTRIBUTE_END = /[\t\n\f\r =>/]/g;
const VALUE_END = /[\t\n\f\r >]/g;
const TAG = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes']);
const BOOKMARK_ATTRIBUTES = new Set(['href', 'add_date', 'last_modified']);

function find(pattern, text, start) {
  pattern.lastIndex = start;
  return pattern.exec(text)?.index ?? text.length;
}

// Tokenizes only the markup used by Netscape bookmark exports. Attribute values
// such as inline favicons are scanned for their closing delimiter without copying them.
export function bookmarkMarkup(onTag, onText, maxHref) {
  let carry = '', mode = 'text', name, closing, attributes, attribute, capture, quote, skip;
  return function scan(chunk, final = false) {
    const text = carry + chunk;
    carry = '';
    let i = 0;
    while (i < text.length) {
      if (mode === 'skip') {
        skip.pattern.lastIndex = i;
        const match = skip.pattern.exec(text);
        if (!match) {
          if (!final) carry = text.slice(Math.max(i, text.length - skip.tail));
          return;
        }
        i = match.index + (skip.consume ? match[0].length : 0);
        mode = 'text';
      } else if (mode === 'text') {
        const start = text.indexOf('<', i);
        if (start < 0) { onText(text.slice(i)); return; }
        if (start > i) onText(text.slice(i, start));
        i = start;
        if (text.startsWith('<!--', i)) {
          skip = { pattern: /--!?>/g, tail: 3, consume: true };
          mode = 'skip';
          i += 4;
          continue;
        }
        if (!final && text.length - i < 4) {
          const rest = text.slice(i);
          if ('<!--'.startsWith(rest) || rest === '</') { carry = rest; return; }
        }
        TAG.lastIndex = i;
        const tag = TAG.exec(text);
        if (tag) {
          if (!final && TAG.lastIndex === text.length && tag[2].length <= 16) { carry = tag[0]; return; }
          [, closing, name] = tag;
          name = name.length <= 16 ? name.toLowerCase() : '';
          i = TAG.lastIndex;
          attributes = {};
          mode = 'attributes';
        } else if (text.startsWith('<!', i) || text.startsWith('<?', i)) {
          skip = { pattern: />/g, tail: 0, consume: true };
          mode = 'skip';
          i += 2;
        } else {
          onText('<');
          i++;
        }
      } else if (mode === 'attributes') {
        const c = text[i];
        if (c === '>') {
          onTag(name, Boolean(closing), attributes);
          mode = 'text';
          if (!closing && RAW_TEXT.has(name)) {
            skip = { pattern: new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi'), tail: name.length + 2, consume: false };
            mode = 'skip';
          }
          i++;
        } else if (SPACE.test(c) || c === '/' || c === '=') i++;
        else { attribute = ''; mode = 'attribute'; }
      } else if (mode === 'attribute') {
        const end = find(ATTRIBUTE_END, text, i);
        if (attribute.length <= 13) attribute += text.slice(i, Math.min(end, i + 14 - attribute.length));
        i = end;
        if (end < text.length) {
          attribute = attribute.toLowerCase();
          capture = !closing && (name === 'a' || name === 'h3') && BOOKMARK_ATTRIBUTES.has(attribute) && !Object.hasOwn(attributes, attribute) ? attribute : '';
          if (capture) attributes[capture] = '';
          mode = 'after-attribute';
        }
      } else if (mode === 'after-attribute') {
        if (SPACE.test(text[i])) i++;
        else if (text[i] === '=') { i++; mode = 'before-value'; }
        else mode = 'attributes';
      } else if (mode === 'before-value') {
        if (SPACE.test(text[i])) { i++; continue; }
        quote = text[i] === '"' || text[i] === "'" ? text[i++] : '';
        mode = 'value';
      } else if (mode === 'value') {
        const end = quote ? text.indexOf(quote, i) : find(VALUE_END, text, i);
        const stop = end < 0 ? text.length : end;
        if (capture) {
          if (attributes[capture].length + stop - i <= (capture === 'href' ? maxHref : 64)) attributes[capture] += text.slice(i, stop);
          else { attributes[capture] = ''; capture = ''; }
        }
        i = stop;
        if (i < text.length) {
          if (quote) i++;
          mode = 'attributes';
        }
      }
    }
  };
}
