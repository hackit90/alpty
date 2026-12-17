// Keep this syntax disjoint from shell expansion. Never source variables from
// environment, history or vault. Replacement is single-pass and size bounded.
const token = /%([A-Za-z_][A-Za-z0-9_]{0,47})%/g
export function parameterNames(lines: string[]) {
  const names = new Set<string>()
  for (const line of lines)
    for (const m of line.matchAll(token)) {
      names.add(m[1])
      if (names.size > 16) return [...names]
    }
  return [...names]
}
export type Arguments = Map<string, string>
export function resolveParameters(lines: string[], args: Arguments): string[] | undefined {
  const names = parameterNames(lines)
  if (
    names.length > 16 ||
    names.some((k) => !/^[a-zA-Z0-9_./@:+][a-zA-Z0-9_./@:+-]{0,127}$/.test(args.get(k) ?? ''))
  )
    return
  let remaining = 65536
  const result: string[] = []
  for (const line of lines) {
    if (line.length > remaining + 65536) return
    const value = line.replace(token, (_, name: string) => args.get(name)!)
    remaining -= new TextEncoder().encode(value).length
    if (remaining < 0) return
    result.push(value)
  }
  return result
}
