// Let the transaction roll back before returning the usual denial to the caller.
class AccessConflict extends Error {}

export function accessLockError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === '40001') {
    throw new AccessConflict('Access changed during authorization', { cause: error });
  }
  throw error;
}

export function denyConflict<T>(denied: T) {
  return (error: unknown) => {
    if (error instanceof AccessConflict) return denied;
    throw error;
  };
}
