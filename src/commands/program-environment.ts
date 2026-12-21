export type Environment = Readonly<Record<string, string | undefined>>;

export function programEnvironment(
  environment: Environment,
  changes: Environment,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries({ ...environment, ...changes }).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value]],
    ),
  );
}
