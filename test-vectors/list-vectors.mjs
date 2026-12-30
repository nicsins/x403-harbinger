/**
 * Load hp2 / hp2.1 vectors from signatures.json (legacy flat or schemes layout).
 */
export function listVectors(doc) {
  if (doc.schemes) {
    const out = [];
    for (const scheme of Object.keys(doc.schemes)) {
      for (const v of doc.schemes[scheme].vectors) {
        out.push({ scheme, ...v });
      }
    }
    return out;
  }
  return (doc.vectors ?? []).map((v) => ({ scheme: doc.scheme ?? "hp2", ...v }));
}

export function listHp2Vectors(doc) {
  if (doc.schemes?.hp2?.vectors) return doc.schemes.hp2.vectors;
  return doc.vectors ?? [];
}

export function findVector(doc, id, scheme = "hp2") {
  return listVectors(doc).find((v) => v.id === id && (scheme ? v.scheme === scheme : true));
}