export const DEFAULT_SERVICE_NAME = 'FIGO';

export function resolveServiceName(value: string) {
  const name = value.trim();
  return !name || /^finge$/i.test(name) ? DEFAULT_SERVICE_NAME : name;
}
