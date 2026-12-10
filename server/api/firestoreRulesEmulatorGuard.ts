export interface FirestoreRulesEmulatorAddress {
  host: string;
  port: number;
}

/** Accept only the loopback endpoints used by the local Firestore emulator. */
export function parseFirestoreRulesEmulatorHost(
  value: string | undefined,
): FirestoreRulesEmulatorAddress {
  const address = value?.trim();
  if (!address) {
    throw new Error('FIRESTORE_EMULATOR_HOST must point to the local Firestore emulator.');
  }

  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(address);
  if (!match) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST must use loopback (127.0.0.1, localhost, or [::1]).',
    );
  }

  const port = match[2] ? Number(match[2]) : 8080;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('FIRESTORE_EMULATOR_HOST must include a valid port when specified.');
  }

  return {
    host: match[1].toLowerCase() === '[::1]' ? '::1' : match[1].toLowerCase(),
    port,
  };
}
