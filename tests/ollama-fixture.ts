// Synthetic /api/tags row, with no weights, credentials or inference.
export function localModel(name: string) {
  return { name, model: name, digest: 'a'.repeat(64), size: 1024, details: { format: 'gguf' } };
}
