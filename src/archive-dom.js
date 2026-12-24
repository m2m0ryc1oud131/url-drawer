// Declarative shadow roots stay inert in the detached archive document.
export function archiveScopes(root) {
  const scopes = [root];
  for (const scope of scopes) {
    for (const template of scope.querySelectorAll('template[shadowrootmode]')) {
      if (template.content) scopes.push(template.content);
    }
  }
  return scopes;
}

export function archiveNodes(root, selector) {
  return archiveScopes(root).flatMap(scope => [...scope.querySelectorAll(selector)]);
}

export function inlineStyleText(text) {
  return text.replace(/<(?=\/style\b)/gi, '\\3c ');
}
