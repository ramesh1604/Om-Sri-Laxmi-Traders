// Use the same article lookup everywhere inventory can be selected.
const normalize = value => String(value ?? '').normalize('NFKD').toLocaleLowerCase()
  .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function inventoryMatches(product, query) {
  const terms = normalize(query);
  if (!terms) return true;
  const fields = [product.name, product.article_number, product.colour, product.color,
    product.size, product.sku, product.description].map(normalize);
  const text = fields.join(' ');
  const compact = fields.map(field => field.replace(/ /g, '')).join(' ');
  return terms.split(/\s+/).every(term => text.includes(term) || compact.includes(term))
    || compact.includes(terms.replace(/ /g, ''));
}

export function searchInventory(items, query, limit = Infinity) {
  return items.filter(item => inventoryMatches(item, query)).slice(0, limit);
}
