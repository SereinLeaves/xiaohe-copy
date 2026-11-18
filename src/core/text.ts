export function splitSyllables(text: string): string[] {
  return text.split(/\s+/).filter(Boolean)
}

export function shortLabel(text: string, limit = 12): string {
  const characters = Array.from(text.replace(/\s+/g, ' ').trim())
  return characters.length <= limit ? characters.join('') : characters.slice(0, limit).join('') + '…'
}
