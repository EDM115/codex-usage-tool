export type CredentialEnvironment = Record<string, string | undefined>;

export function namedCredentialValues(
  base: string,
  env: CredentialEnvironment,
): Array<{ name: string; suffix: string; value: string }> {
  return Object.entries(env)
    .flatMap(([name, raw]) => {
      if (name !== base && !name.startsWith(`${base}_`)) return [];
      const suffix = name.slice(base.length);
      const value = raw?.trim();
      return value && (suffix === "" || /^_[a-z0-9][a-z0-9_]{0,79}$/i.test(suffix))
        ? [{ name, suffix, value }]
        : [];
    })
    .sort((left, right) => left.suffix.localeCompare(right.suffix, "en", { numeric: true }));
}
