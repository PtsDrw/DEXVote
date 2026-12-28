// ============================================================
// Санитизация HTML для описания голосования
// ------------------------------------------------------------
// Разрешён только узкий белый список тегов и атрибутов,
// чтобы описание нельзя было использовать для XSS.
// ============================================================

const ALLOWED_TAGS = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'BR', 'P', 'DIV',
  'UL', 'OL', 'LI', 'A', 'BLOCKQUOTE', 'SPAN'
]);

const ALLOWED_HREF_PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:'];

export function sanitizeHtml(html) {
  if (!html) return '';

  const template = document.createElement('template');
  template.innerHTML = String(html);

  const walk = (node) => {
    const children = Array.from(node.childNodes);
    children.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) return;

      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        return;
      }

      if (!ALLOWED_TAGS.has(child.tagName)) {
        // Неразрешённый тег: сохраняем его текстовое содержимое
        const text = document.createTextNode(child.textContent || '');
        child.replaceWith(text);
        return;
      }

      // Удаляем все атрибуты, кроме безопасных у ссылок
      const href = child.tagName === 'A' ? child.getAttribute('href') : null;
      Array.from(child.attributes).forEach((attr) => child.removeAttribute(attr.name));

      if (child.tagName === 'A') {
        if (href) {
          try {
            const url = new URL(href, location.href);
            if (ALLOWED_HREF_PROTOCOLS.includes(url.protocol)) {
              child.setAttribute('href', url.href);
              child.setAttribute('target', '_blank');
              child.setAttribute('rel', 'noopener noreferrer');
            }
          } catch { /* некорректный URL — оставляем ссылку без href */ }
        }
      }

      walk(child);
    });
  };

  walk(template.content);
  return template.innerHTML;
}
